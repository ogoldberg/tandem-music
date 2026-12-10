"""The loopkit routing in .agent-workflow.yml: Codex implements, and only Codex may take worker briefs.

The YAML checks always run. The dispatcher checks run loopkit's own worker-dispatch code against
this file when a loopkit checkout is present (LOOPKIT_SCRIPTS, else the usual path); CI has none.
"""
import importlib.util
import os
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
    assert routing["workers"]["allowed_runners"] == ["codex-cli"]


@pytest.fixture(scope="module")
def dispatch():
    module = SCRIPTS / "_worker_dispatch.py"
    if not module.is_file():
        pytest.skip("no loopkit checkout at %s" % SCRIPTS)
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


def test_dispatcher_refuses_an_unlisted_runner(dispatch):
    runner, how = dispatch.resolve_runner("agy-cli", "", str(CONFIG), str(ROOT))
    assert how == "flag"
    with pytest.raises(dispatch.Refused):
        dispatch.check_allowed(runner, dispatch.load_policy(str(CONFIG)), str(CONFIG))
