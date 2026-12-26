"""The loopkit routing in .agent-workflow.yml: Codex implements, and only Codex (Codex Cloud first,
local Codex as the fallback) may take worker briefs.

The YAML checks always run. The dispatcher checks run loopkit's own worker-dispatch code against
this file when a loopkit checkout is present (LOOPKIT_SCRIPTS, else the usual path). loopkit is a
private repository, so GitHub's CI has none and skips them; the two public cloud run tests also skip
with a loopkit older than CLOUD_BENCH_SINCE. TANDEM_REQUIRE_LOOPKIT=1 turns each skip into a failure
for a run that must check them.
"""
import importlib.util
import json
import os
import shutil
import stat
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / ".agent-workflow.yml"
SCRIPTS = Path(os.environ.get("LOOPKIT_SCRIPTS",
                              Path.home() / "src/agent-workflow-kit/plugin/scripts"))


def test_codex_implements_and_is_the_only_worker_runner():
    routing = yaml.safe_load(CONFIG.read_text())["routing"]
    assert routing["implementer"]["default"] == "codex-cli"
    assert routing["workers"]["allowed_runners"] == ["codex-cloud", "codex-cli"]
    # The environment comes from the map on the machine that starts the run.
    assert "codex_cloud_env" not in routing["workers"]


def test_cloud_runs_are_allowed_in_this_public_repository():
    assert yaml.safe_load(CONFIG.read_text())["routing"]["workers"]["cloud_public_ok"] is True


def unavailable(why):
    """Skip, or fail when this run must check the dispatcher."""
    if os.environ.get("TANDEM_REQUIRE_LOOPKIT") == "1":
        pytest.fail("TANDEM_REQUIRE_LOOPKIT=1 but " + why)
    pytest.skip(why)


@pytest.fixture(scope="module")
def dispatch():
    module = SCRIPTS / "_worker_dispatch.py"
    if not module.is_file():
        unavailable("no loopkit checkout at %s" % SCRIPTS)
    sys.path.insert(0, str(SCRIPTS))
    try:
        spec = importlib.util.spec_from_file_location("_worker_dispatch", module)
        loaded = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(loaded)
    finally:
        sys.path.remove(str(SCRIPTS))
    return loaded


def test_dispatcher_selects_and_permits_codex(dispatch):
    runner, how = dispatch.resolve_runner(None, "implement a small change", str(CONFIG), str(ROOT))
    assert (runner, how) == ("codex-cli", "routing.implementer")
    dispatch.check_allowed(runner, dispatch.load_policy(str(CONFIG)), str(CONFIG))


def test_dispatcher_permits_codex_cloud_when_named(dispatch):
    runner, how = dispatch.resolve_runner("codex-cloud", "", str(CONFIG), str(ROOT))
    assert (runner, how) == ("codex-cloud", "flag")
    dispatch.check_allowed(runner, dispatch.load_policy(str(CONFIG)), str(CONFIG))


def test_dispatcher_refuses_an_unlisted_runner(dispatch):
    runner, how = dispatch.resolve_runner("agy-cli", "", str(CONFIG), str(ROOT))
    assert how == "flag"
    with pytest.raises(dispatch.Refused):
        dispatch.check_allowed(runner, dispatch.load_policy(str(CONFIG)), str(CONFIG))


WRAPPERS = ("codex-dispatch.sh", "agy-dispatch.sh", "vibe-dispatch.sh", "opencode-dispatch.sh")


@pytest.fixture
def stubbed(dispatch, tmp_path):
    """loopkit's scripts copied with every runner wrapper replaced by a stub that only logs its
    call, and a linked git worktree holding this repository's .agent-workflow.yml."""
    scripts = tmp_path / "scripts"
    shutil.copytree(SCRIPTS, scripts, ignore=shutil.ignore_patterns("__pycache__"))
    log = tmp_path / "wrappers.log"
    for name in WRAPPERS:
        stub = scripts / name
        stub.write_text('#!/bin/bash\necho "%s $*" >> "%s"\nexit 1\n' % (name, log))
        stub.chmod(stub.stat().st_mode | stat.S_IEXEC)
    repo = tmp_path / "repo"
    repo.mkdir()
    git = ["git", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"]
    shutil.copy(CONFIG, repo / ".agent-workflow.yml")
    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    # No hook from the person's own git config runs here (a global commit-msg hook can refuse the commit).
    # The linked worktree below shares this repository's config, so it runs none either.
    hooks = tmp_path / "no-hooks"
    hooks.mkdir()
    subprocess.run(["git", "-C", str(repo), "config", "core.hooksPath", str(hooks)], check=True)
    subprocess.run(git + ["-C", str(repo), "add", "-A"], check=True)
    subprocess.run(git + ["-C", str(repo), "commit", "-qm", "config"], check=True)
    worktree = tmp_path / "wt"
    subprocess.run(["git", "-C", str(repo), "worktree", "add", "-q", "--detach", str(worktree)],
                   check=True)

    def run(*runner):
        env = {k: v for k, v in os.environ.items() if not k.startswith("LOOPKIT_")}
        env["LOOPKIT_RUNNER_HEALTH_FILE"] = str(tmp_path / "health.json")
        proc = subprocess.run(
            ["bash", str(scripts / "worker-dispatch.sh"), "--worktree", str(worktree),
             "--task-id", "ROUTE.1", "--run-dir", str(tmp_path / "run"), *runner, "--",
             "--goal", "check the routing", "--spec", "docs/ROADMAP.md#route",
             "--allow", "README.md", "--probe", "true"],
            cwd=worktree, env=env, capture_output=True, text=True, timeout=120)
        called = log.read_text().splitlines() if log.exists() else []
        return proc, called

    return run


def test_entry_point_refuses_an_unlisted_runner_before_its_wrapper(stubbed):
    proc, called = stubbed("--runner", "agy-cli")
    assert proc.returncode == 5, proc.stdout + proc.stderr
    assert "LOOPKIT_WORKER_REFUSED=" in proc.stdout
    assert "allowed_runners" in proc.stdout + proc.stderr
    assert called == []


def test_entry_point_hands_codex_work_to_the_codex_wrapper(stubbed):
    proc, called = stubbed()
    assert "LOOPKIT_WORKER_REFUSED=" not in proc.stdout, proc.stdout + proc.stderr
    assert [line.split()[0] for line in called] == ["codex-dispatch.sh"], proc.stdout + proc.stderr


GOAL = "synthetic goal of the public cloud run test"
ACTIVATE = "echo synthetic-activation"

# The first loopkit release with all that `public_cloud` and its tests use: the test bench's names
# below, and the dispatcher's --wall-seconds (the last to come).
CLOUD_BENCH_SINCE = "v0.0.427"
BENCH_METHODS = ("setUp", "tearDown", "git", "github_origin", "gh_says", "config", "dispatch", "argv",
                 "cloud_records", "remote_branches")


def cloud_bench():
    """loopkit's test_worker_dispatch module, once it is known to have what `public_cloud` uses."""
    if (SCRIPTS / "test_worker_dispatch.py").is_file():
        import test_worker_dispatch as loopkit
        bench = getattr(loopkit, "CodexExecCloudTests", None)
        missing = [name for name in ("CodexExecCloudTests", "SAVED_ENV") if not hasattr(loopkit, name)]
        missing += [name for name in BENCH_METHODS if bench and not hasattr(bench, name)]
        if '"--wall-seconds"' not in (SCRIPTS / "_worker_dispatch.py").read_text():
            missing.append("--wall-seconds")
        if not missing:
            return loopkit
    else:
        missing = ["test_worker_dispatch.py"]
    unavailable("the loopkit at %s has no %s: the public cloud run tests need loopkit %s or newer "
                "(update that checkout, or point LOOPKIT_SCRIPTS at the plugin/scripts of a newer one)"
                % (SCRIPTS, ", ".join(missing), CLOUD_BENCH_SINCE))


@pytest.fixture
def public_cloud(dispatch, monkeypatch, tmp_path):
    """loopkit's own cloud test bench: a stub codex CLI, a bare repository in place of GitHub, and
    a gh that says this repository is public. The machine map names this repository. Nothing here
    reaches the network."""
    # The bench commits in setUp(). As in `stubbed`, nothing from the person's own git config runs here
    # (a global commit-msg hook can refuse the commit). The bench copies this environment.
    gitconfig = tmp_path / "gitconfig"
    gitconfig.write_text("")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(gitconfig))
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    monkeypatch.syspath_prepend(str(SCRIPTS))
    loopkit = cloud_bench()

    class Bench(loopkit.CodexExecCloudTests):
        def runTest(self):
            pass

    bench = Bench()
    ready = False
    try:
        bench.setUp()
        ready = True
        bench.github_origin()
        bench.git(bench.main, "remote", "set-url", "origin", "git@github.com:ogoldberg/tandem-music.git")
        bench.gh_says("PUBLIC")
        bench.env["STUB_WRITE"] = str(bench.wt / "a.txt")
        Path(bench.env["LOOPKIT_CODEX_CLOUD_ENVS"]).write_text(json.dumps({"schema": 1, "repos": {
            "ogoldberg/tandem-music": {"env": loopkit.SAVED_ENV, "activate": ACTIVATE}}}))
        bench.saved_env = loopkit.SAVED_ENV

        def run(config):
            proc, out = bench.dispatch(
                "--config", bench.config(config), "--wall-seconds", "20",
                brief=["--goal", GOAL, "--spec", "docs/ROADMAP.md#route", "--allow", "a.txt",
                       "--probe", "test -s a.txt"],
                env={"STUB_EXEC_MODE": "good"})
            assert proc.returncode == 0, proc.stdout + proc.stderr
            return out

        yield bench, run
    finally:
        if ready:
            bench.tearDown()
        bench.doCleanups()


def test_implicit_dispatch_runs_in_the_cloud_with_the_saved_environment(public_cloud):
    bench, run = public_cloud
    out = run(CONFIG.read_text())
    assert out["LOOPKIT_WORKER_RUNNER"] == "codex-cloud"
    assert bench.argv()[2:4] == ["--env", bench.saved_env]
    # What the comment at cloud_public_ok says becomes public.
    (entry, events), = bench.cloud_records()

    def published(commit, name):
        return subprocess.check_output(
            ["git", "--git-dir", str(bench.remote), "show", "%s:.loopkit-worker/%s" % (commit, name)],
            text=True)

    brief = published(entry["handle"]["brief_commit"], "brief.md")
    assert GOAL in brief and ACTIVATE in brief
    assert "## Status" in published(events[-1]["head"], "report.md")


def test_without_the_opt_in_nothing_is_published_and_no_cloud_run_starts(public_cloud):
    bench, run = public_cloud
    config = CONFIG.read_text()
    without = "".join(line for line in config.splitlines(keepends=True)
                      if not line.lstrip().startswith("cloud_public_ok:"))
    assert without != config
    out = run(without)
    assert out["LOOPKIT_WORKER_RUNNER"] == "codex-cli"
    assert bench.remote_branches() == []
    assert bench.cloud_records() == []
    assert not (bench.tmp / "argv.json").exists()
