import importlib.util
import json
import os
import stat
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
MODS = ROOT / "herdr-quotas" / "mods" / "agent-quotas"
STATUS = ROOT / "herdr-status" / "mods" / "enhanced-status"

WORK_USAGE = {"five_hour": {"utilization": 80}}
PERSONAL_USAGE = {"five_hour": {"utilization": 5}}


def load(name):
    spec = importlib.util.spec_from_file_location(name, MODS / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class ClaudeAccountTest(unittest.TestCase):
    """The account shown must be the account the numbers belong to."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        env = mock.patch.dict(os.environ, {"HOME": tmp.name, "XDG_CACHE_HOME": f"{tmp.name}/.cache"})
        env.start()
        self.addCleanup(env.stop)
        self.limits = load("claude_limits")
        self.now_ms = int(time.time() * 1000)

    def write_profile(self, path, email, fetched_at, usage=None):
        target = self.home / path
        target.parent.mkdir(parents=True, exist_ok=True)
        cached = {"fetchedAtMs": fetched_at, "utilization": usage} if usage else {"fetchedAtMs": fetched_at}
        target.write_text(json.dumps({"oauthAccount": {"emailAddress": email}, "cachedUsageUtilization": cached}))

    def both_profiles(self, work_usage=None):
        self.write_profile(".claude-work/.claude.json", "work@example.com", self.now_ms - 1000, work_usage)
        self.write_profile(".claude/.claude.json", "me@example.com", self.now_ms - 9000)

    def get(self, tokens, usage_by_token):
        with mock.patch.object(self.limits, "read_keychain", side_effect=tokens.get), \
             mock.patch.object(self.limits, "fetch_live_usage", side_effect=usage_by_token.get):
            return self.limits.get_claude_limits()

    def service(self, folder):
        return self.limits.keychain_services(str(self.home / folder))[0]

    def test_default_login_is_not_used_for_another_config_folder(self):
        self.both_profiles(work_usage={"five_hour": {"utilization": 70}})
        res = self.get({"Claude Code-credentials": "personal"}, {"personal": PERSONAL_USAGE})
        self.assertEqual(res["oauthAccount"]["emailAddress"], "work@example.com")
        self.assertEqual(res["utilization"]["five_hour"]["utilization"], 70)

    def test_falling_back_to_another_account_shows_that_account(self):
        self.both_profiles()
        res = self.get({"Claude Code-credentials": "personal"}, {"personal": PERSONAL_USAGE})
        self.assertEqual(res["oauthAccount"]["emailAddress"], "me@example.com")
        self.assertEqual(res["utilization"], PERSONAL_USAGE)

    def test_expired_login_does_not_hide_the_same_accounts_other_login(self):
        self.write_profile(".claude/.claude.json", "me@example.com", self.now_ms - 1000)
        tokens = {self.service(".claude"): "expired", "Claude Code-credentials": "personal"}
        self.assertEqual(self.get(tokens, {"personal": PERSONAL_USAGE})["utilization"], PERSONAL_USAGE)

    def test_cache_of_one_account_is_not_shown_for_another(self):
        self.both_profiles()
        tokens = {self.service(".claude-work"): "work", "Claude Code-credentials": "personal"}
        usage = {"work": WORK_USAGE, "personal": PERSONAL_USAGE}
        self.assertEqual(self.get(tokens, usage)["utilization"], WORK_USAGE)

        self.write_profile(".claude/.claude.json", "me@example.com", self.now_ms - 500)
        res = self.get(tokens, usage)
        self.assertEqual(res["oauthAccount"]["emailAddress"], "me@example.com")
        self.assertEqual(res["utilization"], PERSONAL_USAGE)

    def test_recent_result_of_the_same_account_comes_from_the_cache(self):
        self.both_profiles()
        tokens = {self.service(".claude-work"): "work"}
        self.get(tokens, {"work": WORK_USAGE})
        res = self.get({}, {})
        self.assertEqual((res["source"], res["utilization"]), ("cache", WORK_USAGE))


class CodexTimeoutTest(unittest.TestCase):
    def test_silent_app_server_does_not_block_the_probe(self):
        with tempfile.TemporaryDirectory() as tmp:
            codex = Path(tmp) / "codex"
            # Like the npm package: a launcher whose child holds the pipes
            codex.write_text("#!/bin/sh\nsleep 12\nexit 0\n")
            codex.chmod(codex.stat().st_mode | stat.S_IXUSR)
            limits = load("codex_limits")
            with mock.patch.dict(os.environ, {"HOME": tmp, "PATH": f"{tmp}:/usr/bin:/bin"}), \
                 mock.patch.object(limits, "RPC_TIMEOUT_SEC", 0.3, create=True):
                start = time.monotonic()
                self.assertIsNone(limits.get_codex_limits())
                self.assertLess(time.monotonic() - start, 5)


class AntigravityCredentialTest(unittest.TestCase):
    def test_probe_does_not_read_the_keychain(self):
        limits = load("antigravity_limits")
        with mock.patch.object(limits, "get_antigravity_limits_from_cli", return_value=None), \
             mock.patch.object(limits.subprocess, "run") as run:
            limits.get_antigravity_limits()
        run.assert_not_called()


class SharedProbeTest(unittest.TestCase):
    def test_status_and_quotas_ship_the_same_probes(self):
        for name in ("codex_limits.py", "antigravity_limits.py"):
            self.assertEqual((MODS / name).read_text(), (STATUS / name).read_text(), name)


if __name__ == "__main__":
    unittest.main()
