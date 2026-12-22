"""SEC.9: the hashed requirement locks and the pinned CI actions.

The requirements-*.in files are what a person edits; tools/locks/compile.sh compiles each into the
requirements-*.txt lock that is installed (Vercel installs requirements.txt). These tests check that
every lock still satisfies its source, that every package in a lock carries hashes (so pip and uv
check each file), and that CI pins its actions to commit SHAs and audits every lock.
"""
import os
import re
import subprocess
import sys
import textwrap
from pathlib import Path

import pytest
from packaging.requirements import Requirement
from packaging.utils import canonicalize_name

ROOT = Path(__file__).resolve().parent.parent
LOCKS = {
    "requirements.txt": "requirements.in",
    "requirements-dev.txt": "requirements-dev.in",
    "requirements-e2e.txt": "requirements-e2e.in",
    "requirements-desktop.txt": "requirements-desktop.in",
    "requirements-models.txt": "requirements-models.in",
    "tools/locks/audit.txt": "tools/locks/audit.in",
}
# The models lock is compiled for the Mac app on Apple silicon (compile.sh), so its markers are read there.
MAC_ARM64 = {"sys_platform": "darwin", "platform_machine": "arm64", "platform_system": "Darwin"}


def source_requirements(path: Path):
    """The requirements in a .in file and the files it includes with -r."""
    out = []
    for line in path.read_text().splitlines():
        line = line.split("#", 1)[0].strip()
        if not line:
            continue
        if line.startswith("-r "):
            out += source_requirements(path.parent / line[3:].strip())
        elif not line.startswith("-"):
            out.append(Requirement(line))
    return out


def lock_entries(path: Path):
    """{name: (version, hashes)} from a compiled lock (one `name==version \\` line, then its hashes)."""
    entries, name = {}, None
    for line in path.read_text().splitlines():
        m = re.match(r"^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?==([^\s;\\]+)", line)
        if m:
            name = canonicalize_name(m.group(1))
            entries[name] = (m.group(3), [])
        elif name and line.strip().startswith("--hash=sha256:"):
            entries[name][1].append(line.strip().split(":", 1)[1].rstrip(" \\"))
    return entries


@pytest.mark.parametrize("lock,source", LOCKS.items())
def test_every_package_in_a_lock_is_pinned_with_hashes(lock, source):
    text = (ROOT / lock).read_text()
    entries = lock_entries(ROOT / lock)
    assert entries, lock
    # Every requirement line is an exact pin: nothing unpinned slips past the hash check.
    reqs = [l for l in text.splitlines() if l and not l[0].isspace() and not l.startswith("#")]
    assert len(reqs) == len(entries), [l for l in reqs if "==" not in l]
    for name, (version, hashes) in entries.items():
        assert hashes and all(re.fullmatch(r"[0-9a-f]{64}", h) for h in hashes), (lock, name)


@pytest.mark.parametrize("lock,source", LOCKS.items())
def test_every_lock_satisfies_its_source(lock, source):
    entries = lock_entries(ROOT / lock)
    env = MAC_ARM64 if lock == "requirements-models.txt" else None
    for req in source_requirements(ROOT / source):
        if req.marker is not None and not req.marker.evaluate(env):
            continue
        name = canonicalize_name(req.name)
        assert name in entries, f"{lock} does not lock {req.name}: run sh tools/locks/compile.sh"
        assert req.specifier.contains(entries[name][0], prereleases=True), \
            f"{lock} has {req.name}=={entries[name][0]}, {source} asks {req.specifier}: run sh tools/locks/compile.sh"


def test_the_hosted_lock_does_not_carry_the_model_packages():
    # The hosted app must never install the Mac app's model runtime (MODEL.1).
    assert not {"torch", "transformers", "demucs", "mlx"} & set(lock_entries(ROOT / "requirements.txt"))


def test_the_environments_built_on_the_hosted_app_lock_its_versions():
    hosted = lock_entries(ROOT / "requirements.txt")
    for lock in ("requirements-dev.txt", "requirements-e2e.txt", "requirements-desktop.txt"):
        entries = lock_entries(ROOT / lock)
        for name, (version, _) in hosted.items():
            if name in entries:
                assert entries[name][0] == version, (lock, name)


def workflow_steps():
    for wf in sorted((ROOT / ".github" / "workflows").glob("*.yml")):
        for n, line in enumerate(wf.read_text().splitlines(), 1):
            m = re.match(r"^\s*-?\s*uses:\s*(\S+)", line)
            if m:
                yield wf.name, n, m.group(1), line


def test_every_ci_action_is_pinned_to_a_commit():
    steps = list(workflow_steps())
    assert steps
    for name, n, ref, line in steps:
        assert re.fullmatch(r"[\w.-]+/[\w./-]+@[0-9a-f]{40}", ref), f"{name}:{n} {ref} is not pinned to a commit SHA"
        assert re.search(r"#\s*v\d", line), f"{name}:{n} says which release the SHA is"


def test_ci_audits_every_lock_and_installs_the_auditor_from_its_lock():
    text = (ROOT / ".github" / "workflows" / "tests.yml").read_text()
    audit = text[text.index("\n  audit:"):text.index("\n  backend:")]
    assert "pip install -r tools/locks/audit.txt" in audit
    for lock in LOCKS:
        if lock.startswith("requirements"):
            assert lock in audit, f"the audit job does not audit {lock}"
    assert "pip_audit" in audit and "--require-hashes" in audit


def test_the_only_audit_exception_is_pillows_unfixed_advisory_in_the_test_locks():
    """GHSA-rr9w-vmjp-9cg9 (ImageMath divide on a crafted TIFF) has no fixed pillow. Only the dev and e2e
    locks have pillow (matplotlib brings it) and nothing here calls ImageMath. When pillow moves past
    13.0.0 this fails: remove the exception from the audit job, or check that it is still needed."""
    text = (ROOT / ".github" / "workflows" / "tests.yml").read_text()
    audit = text[text.index("\n  audit:"):text.index("\n  backend:")]
    assert re.findall(r"--ignore-vuln[ =]+([\w-]+)", text) == ["GHSA-rr9w-vmjp-9cg9"]
    assert re.search(
        r'ignore=""\n\s*case "\$lock" in\n'
        r'\s*requirements-dev\.txt\|requirements-e2e\.txt\) ignore="--ignore-vuln GHSA-rr9w-vmjp-9cg9" ;;\n'
        r"\s*esac\n", audit), "the exception is for the dev and e2e locks only"
    pillow = {lock: lock_entries(ROOT / lock)["pillow"][0] for lock in LOCKS if "pillow" in lock_entries(ROOT / lock)}
    assert pillow == {"requirements-dev.txt": "13.0.0", "requirements-e2e.txt": "13.0.0"}


def run_audit_step(tmp_path, advisories):
    """Run the workflow's own audit script with a stand-in for `python -m pip_audit` that knows `advisories`
    ({lock: ids}) and, like pip-audit, exits 1 when a lock has one that --ignore-vuln does not name."""
    text = (ROOT / ".github" / "workflows" / "tests.yml").read_text()
    audit = text[text.index("\n  audit:"):text.index("\n  backend:")]
    script = textwrap.dedent(audit[audit.index("- run: |\n") + len("- run: |\n"):])
    stand_in = tmp_path / "python"
    stand_in.write_text(f"""#!{sys.executable}
import sys
args = sys.argv[1:]
assert args[:2] == ["-m", "pip_audit"] and "--require-hashes" in args, args
lock = args[args.index("-r") + 1]
ignored = {{args[i + 1] for i, a in enumerate(args) if a == "--ignore-vuln"}}
found = set({advisories!r}.get(lock, ())) - ignored
print("audited", lock, sorted(found))
sys.exit(1 if found else 0)
""")
    stand_in.chmod(0o755)
    env = {**os.environ, "PATH": f"{tmp_path}{os.pathsep}{os.environ['PATH']}"}
    return subprocess.run(["bash", "-e", "-c", script], cwd=ROOT, env=env, capture_output=True, text=True, timeout=60)


PILLOW = "GHSA-rr9w-vmjp-9cg9"
REQUIREMENT_LOCKS = [lock for lock in LOCKS if lock.startswith("requirements")]


def test_the_audit_step_lets_the_pillow_advisory_through_in_the_test_locks(tmp_path):
    run = run_audit_step(tmp_path, {"requirements-dev.txt": [PILLOW], "requirements-e2e.txt": [PILLOW]})
    assert run.returncode == 0, run.stdout + run.stderr
    assert [line.split()[1] for line in run.stdout.splitlines() if line.startswith("audited")] == REQUIREMENT_LOCKS


@pytest.mark.parametrize("lock", REQUIREMENT_LOCKS)
def test_the_audit_step_fails_on_any_other_advisory_in_every_lock(tmp_path, lock):
    run = run_audit_step(tmp_path, {lock: [PILLOW, "PYSEC-2026-2249"]})
    assert run.returncode == 1 and f"audited {lock} " in run.stdout and "PYSEC-2026-2249" in run.stdout


@pytest.mark.parametrize("lock", ["requirements.txt", "requirements-desktop.txt", "requirements-models.txt"])
def test_the_audit_step_fails_on_the_pillow_advisory_outside_the_test_locks(tmp_path, lock):
    run = run_audit_step(tmp_path, {lock: [PILLOW]})
    assert run.returncode == 1 and f"audited {lock} ['{PILLOW}']" in run.stdout


def test_ci_installs_the_backend_and_e2e_jobs_from_the_locks():
    text = (ROOT / ".github" / "workflows" / "tests.yml").read_text()
    assert "pip install -r requirements-dev.txt" in text
    assert "pip install -r requirements-e2e.txt" in text
