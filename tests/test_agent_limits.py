"""Runs the real agent_limits.py on a pretend computer with stand-ins for codex, agy and lsof."""

import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "agent_limits.py"
MINUTE = 60
HOUR = 60 * MINUTE
DAY = 24 * HOUR
FIVE_HOURS, WEEK = 300, 10080
TAIPEI = timezone(timedelta(hours=8))

# Logs which account asked, then answers like `codex app-server`
CODEX = """#!{python}
import json, os, sys
home = os.environ["CODEX_HOME"]
with open({log!r}, "a") as log:
    log.write("codex " + os.path.basename(home) + "\\n")
answer = json.loads(open(os.path.join(home, "answer.json")).read())
for line in sys.stdin:
    request = json.loads(line)
    if request["method"] == "account/rateLimits/read":
        print(json.dumps({{"id": request["id"], **answer}}), flush=True)
        open(os.path.join(home, "answered"), "w").close()
"""

AGY = """#!/bin/sh
echo "agy $*" >> "{log}"
sleep "$(cat "{home}/agy-takes" 2>/dev/null || echo 0)"
cat "{home}/agy-answer.json"
"""

# Only what the program was asked about, in the format of `lsof -F pn`
LSOF = """#!/bin/sh
echo "lsof" >> "{log}"
cat "{home}/lsof-answer"
"""

FORBIDDEN = """#!/bin/sh
echo "{name}" >> "{log}"
exit 1
"""

# Everything the script opens, runs and connects to
WATCH = """
import runpy, sys
def watch(event, details):
    if event in ("open", "subprocess.Popen", "socket.connect", "socket.getaddrinfo"):
        print(event, details[0], file=sys.stderr)
sys.addaudithook(watch)
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name="__main__")
"""


def iso(seconds):
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat()


def midnight_in_taipei():
    day = datetime.now(TAIPEI).date()
    return datetime(day.year, day.month, day.day, tzinfo=TAIPEI).timestamp()


class Computer(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name).resolve()
        self.now = time.time()
        self.log = self.home / "programs.log"
        self.log.touch()
        self.bin = self.home / "bin"
        for name in ("security", "curl"):
            self.program(name, FORBIDDEN.format(name=name, log=self.log))

    def program(self, name, text):
        self.bin.mkdir(exist_ok=True)
        (self.bin / name).write_text(text)
        (self.bin / name).chmod(0o755)

    def write(self, name, content, at=None):
        path = self.home / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content if isinstance(content, str) else json.dumps(content))
        if at:
            os.utime(path, (at, at))
        return path

    def started(self):
        return self.log.read_text().splitlines()

    def wait_until(self, happened):
        deadline = time.monotonic() + 10
        while not happened():
            self.assertLess(time.monotonic(), deadline, self.started())
            time.sleep(0.02)

    def run_script(self, *options, before=(sys.executable, "-B")):
        done = subprocess.run(
            [*before, str(SCRIPT), *options],
            env={
                "HOME": str(self.home),
                "PATH": f"{self.bin}:/usr/bin:/bin",
                "TZ": "Asia/Taipei",
            },
            capture_output=True,
            text=True,
            timeout=30,
        )
        self.assertEqual(done.returncode, 0, done.stderr)
        return done

    def limits(self, *options):
        return json.loads(self.run_script(*options).stdout)

    # Claude Code

    def claude_account(self, name=".claude", **usage_page):
        (self.home / name / "projects").mkdir(parents=True, exist_ok=True)
        if usage_page:
            self.usage_page(f"{name}/.claude.json", **usage_page)

    def usage_page(
        self, file, five=None, week=None, at=0, login="me", seen_by="me", **more
    ):
        """What Claude Code writes down when someone opens /usage."""
        usage = {**more}
        for key, limit in (("five_hour", five), ("seven_day", week)):
            if limit:
                used, resets_in = limit
                resets_at = resets_in and iso(self.now + resets_in)
                usage[key] = {"utilization": used, "resets_at": resets_at}
        self.write(
            file,
            {
                "oauthAccount": {"accountUuid": login},
                "cachedUsageUtilization": {
                    "accountUuid": seen_by,
                    "fetchedAtMs": int((self.now + at) * 1000),
                    "utilization": usage,
                },
            },
        )

    def statusline(
        self,
        five,
        week=(20, 3 * DAY),
        at=0,
        account=".claude",
        session="a",
        api_time=1000,
    ):
        """Claude Code runs the status line command, and that saves what it was given."""

        def limit(value):
            return {
                "used_percentage": value[0],
                "resets_at": int(self.now + value[1]),
            }

        self.write(
            ".cache/herdr/claude-statusline.json",
            {
                "session_id": session,
                "transcript_path": f"{self.home}/{account}/projects/x/{session}.jsonl",
                "cost": {"total_api_duration_ms": api_time},
                "rate_limits": {"five_hour": limit(five), "seven_day": limit(week)},
            },
            at=self.now + at,
        )

    def claude(self, name=""):
        return next(a for a in self.limits()["claude"] if a["name"] == name)

    def used(self, account):
        return {window["minutes"]: window["used"] for window in account["windows"]}

    # Codex

    def codex_account(self, name=".codex"):
        (self.home / name / "sessions").mkdir(parents=True, exist_ok=True)

    def rollout(
        self, primary, at, account=".codex", secondary=None, plan="plus", **more
    ):
        def limit(value):
            if not value:
                return None
            minutes, used, resets_in = value
            return {
                "window_minutes": minutes,
                "used_percent": used,
                "resets_at": int(self.now + resets_in),
            }

        limits = {
            "limit_id": "codex",
            "primary": limit(primary),
            "secondary": limit(secondary),
            "plan_type": plan,
            **more,
        }
        lines = [
            {"timestamp": iso(self.now + at), "payload": {"rate_limits": limits}},
            {"timestamp": iso(self.now + at), "payload": {"rate_limits": None}},
        ]
        self.write(
            f"{account}/sessions/2026/12/30/rollout-{int(self.now + at)}.jsonl",
            "".join(json.dumps(line) + "\n" for line in lines),
            at=self.now + at,
        )

    def codex_answers(
        self, used, resets_in=4 * DAY, account=".codex", resets=0, error=None
    ):
        self.program("codex", CODEX.format(python=sys.executable, log=str(self.log)))
        limits = {
            "limitId": "codex",
            "planType": "plus",
            "primary": {
                "usedPercent": used,
                "windowDurationMins": WEEK,
                "resetsAt": int(self.now + resets_in),
            },
            "secondary": None,
        }
        result = {
            "rateLimits": limits,
            "rateLimitsByLimitId": {"codex": limits},
            "rateLimitResetCredits": {"availableCount": resets},
        }
        self.write(
            f"{account}/answer.json", {"error": error} if error else {"result": result}
        )

    # Antigravity

    def antigravity(self, model="Gemini 3.8 Flash (Medium)"):
        self.write(".gemini/antigravity-cli/settings.json", {"model": model})

    def agy_answers(self, gemini=12, takes=0):
        def bucket(window, used, resets_in):
            return {
                "window": window,
                "remaining_fraction": 1 - used / 100,
                "reset_time": iso(self.now + resets_in),
            }

        groups = [
            {
                "name": "Gemini Models",
                "buckets": [
                    bucket("5h", gemini, 3 * HOUR),
                    bucket("weekly", 8, 5 * DAY),
                ],
            },
            {"name": "Claude and GPT Models", "buckets": [bucket("weekly", 3, DAY)]},
            {"name": "Gemini 4 Argon", "buckets": [bucket("weekly", 50, DAY)]},
        ]
        self.write("agy-answer.json", {"command": {"data": {"groups": groups}}})
        self.write("agy-takes", str(takes))
        self.program("agy", AGY.format(log=self.log, home=self.home))


class AccountsTest(Computer):
    def test_every_folder_with_records_is_an_account(self):
        for name in (".claude", ".claude-work", ".claude-client-x"):
            self.claude_account(name)
        for name in (".codex", ".codex-work"):
            self.codex_account(name)
        (self.home / ".claude-empty").mkdir()
        limits = self.limits()
        self.assertEqual(
            [a["name"] for a in limits["claude"]], ["", "client-x", "work"]
        )
        self.assertEqual([a["name"] for a in limits["codex"]], ["", "work"])
        self.assertEqual(limits["codex"][1]["folder"], str(self.home / ".codex-work"))

    def test_two_names_for_one_folder_are_one_account(self):
        self.claude_account(".claude-work")
        (self.home / ".claude").symlink_to(self.home / ".claude-work")
        [account] = self.limits()["claude"]
        self.assertEqual(account["name"], "")
        self.assertEqual(
            account["folders"], [f"{self.home}/.claude", f"{self.home}/.claude-work"]
        )

    def test_accounts_that_share_only_their_records_stay_separate(self):
        self.claude_account(five=(10, HOUR))
        (self.home / ".claude-work").mkdir()
        (self.home / ".claude-work/projects").symlink_to(self.home / ".claude/projects")
        self.usage_page(".claude-work/.claude.json", five=(70, HOUR))
        self.assertEqual(self.used(self.claude("work")), {FIVE_HOURS: 70})

    def test_a_tool_without_a_folder_is_left_out(self):
        self.assertEqual(
            self.limits(),
            {"claude": [], "codex": [], "antigravity": None, "codexTerminal": None},
        )

    def test_the_account_used_last_can_be_told(self):
        self.claude_account()
        self.claude_account(".claude-work")
        old = self.now - DAY
        for name in (".claude", ".claude-work"):
            os.utime(self.home / name / "projects", (old, old))
        self.write(".claude/history.jsonl", "", at=self.now - 9 * MINUTE)
        self.write(".claude-work/history.jsonl", "", at=self.now - 2 * MINUTE)
        self.codex_account()
        self.codex_account(".codex-work")
        self.rollout((WEEK, 1, DAY), at=-HOUR)
        self.rollout((WEEK, 1, DAY), at=-DAY, account=".codex-work")
        limits = self.limits()
        newest = {
            tool: max(limits[tool], key=lambda a: a["usedAt"])["name"]
            for tool in ("claude", "codex")
        }
        self.assertEqual(newest, {"claude": "work", "codex": ""})


class ClaudeTest(Computer):
    def test_numbers_come_from_the_usage_page(self):
        self.claude_account(five=(42, 2 * HOUR), week=(18, 6 * DAY), at=-8 * MINUTE)
        account = self.claude()
        self.assertEqual(self.used(account), {FIVE_HOURS: 42, WEEK: 18})
        self.assertAlmostEqual(account["at"] / 1000, self.now - 8 * MINUTE, delta=1)
        resets_at = account["windows"][0]["resetsAt"] / 1000
        self.assertAlmostEqual(resets_at, self.now + 2 * HOUR, delta=1)

    def test_the_default_account_may_keep_its_config_next_to_its_folder(self):
        self.claude_account(five=(5, HOUR), at=-HOUR)
        self.usage_page(".claude.json", five=(9, HOUR), at=-MINUTE)
        self.claude_account(".claude-work")
        self.assertEqual(self.used(self.claude()), {FIVE_HOURS: 9})
        self.assertEqual(self.used(self.claude("work")), {})

    def test_numbers_come_from_the_status_line_for_the_right_account(self):
        self.claude_account()
        self.claude_account(".claude-work")
        self.statusline((30, HOUR), account=".claude-work")
        self.limits()
        self.statusline((4, HOUR), account=".claude", session="b")
        self.assertEqual(self.used(self.claude()), {FIVE_HOURS: 4, WEEK: 20})
        self.assertEqual(self.used(self.claude("work")), {FIVE_HOURS: 30, WEEK: 20})

    def test_a_status_line_of_a_folder_that_is_a_link_belongs_to_its_account(self):
        self.claude_account(".claude-work")
        (self.home / ".claude").symlink_to(self.home / ".claude-work")
        self.statusline((30, HOUR), account=".claude-work")
        self.assertEqual(self.used(self.claude()), {FIVE_HOURS: 30, WEEK: 20})

    def test_no_numbers(self):
        self.claude_account()
        account = self.claude()
        self.assertEqual((account["windows"], account["at"]), ([], None))

    def test_a_number_is_gone_after_its_reset(self):
        self.claude_account(five=(76, -3 * HOUR), week=(61, DAY), at=-DAY)
        account = self.claude()
        self.assertEqual(self.used(account), {FIVE_HOURS: None, WEEK: 61})
        resets_at = account["windows"][0]["resetsAt"] / 1000
        self.assertAlmostEqual(resets_at, self.now - 3 * HOUR, delta=1)

    def test_a_window_that_has_not_started_ends_with_its_length(self):
        self.claude_account(five=(0, None), at=-HOUR)
        [window] = self.claude()["windows"]
        self.assertEqual((window["used"], window["resetsAt"]), (0, None))
        self.assertAlmostEqual(window["endsAt"] / 1000, self.now + 4 * HOUR, delta=1)
        self.claude_account(five=(0, None), at=-6 * HOUR)
        self.assertEqual(self.used(self.claude()), {FIVE_HOURS: None})

    def test_the_number_received_later_wins_even_when_it_is_lower(self):
        self.claude_account(five=(50, HOUR), at=-2 * HOUR)
        self.statusline((55, HOUR), at=-90 * MINUTE, api_time=1000)
        self.limits()
        self.statusline((60, HOUR), at=-80 * MINUTE, api_time=2000)
        self.assertEqual(self.used(self.claude())[FIVE_HOURS], 60)
        self.usage_page(".claude/.claude.json", five=(35, HOUR), at=-MINUTE)
        self.assertEqual(self.used(self.claude())[FIVE_HOURS], 35)

    def test_the_higher_number_wins_when_the_order_is_unknown(self):
        self.claude_account(five=(50, HOUR), at=-HOUR)
        self.statusline((40, HOUR), at=-MINUTE)
        self.assertEqual(self.used(self.claude())[FIVE_HOURS], 50)
        self.statusline((65, HOUR), at=-MINUTE, session="b")
        self.assertEqual(self.used(self.claude())[FIVE_HOURS], 65)

    def test_the_next_window_replaces_a_higher_number(self):
        self.claude_account(five=(90, MINUTE), at=-HOUR)
        self.statusline((1, 5 * HOUR))
        self.assertEqual(self.used(self.claude())[FIVE_HOURS], 1)

    def test_an_idle_session_that_writes_old_numbers_again_changes_nothing(self):
        self.claude_account()
        self.statusline((70, HOUR), at=-30 * MINUTE, session="idle", api_time=500)
        self.limits()
        self.usage_page(".claude/.claude.json", five=(20, HOUR), at=-10 * MINUTE)
        self.assertEqual(self.used(self.claude())[FIVE_HOURS], 20)
        self.statusline((70, HOUR), at=-MINUTE, session="idle", api_time=500)
        account = self.claude()
        self.assertEqual(self.used(account)[FIVE_HOURS], 20)
        self.statusline((22, HOUR), session="idle", api_time=900)
        self.assertEqual(self.used(self.claude())[FIVE_HOURS], 22)

    def test_numbers_from_before_another_login_are_not_used(self):
        self.claude_account(five=(80, HOUR), login="new", seen_by="old")
        self.assertEqual(self.used(self.claude()), {})

    def test_status_line_numbers_from_before_another_login_are_not_used(self):
        self.claude_account(five=(10, HOUR), at=-HOUR)
        self.statusline((80, 4 * HOUR), at=-MINUTE)
        self.assertEqual(self.used(self.claude())[FIVE_HOURS], 80)
        self.usage_page(
            ".claude/.claude.json", five=(3, HOUR), login="new", seen_by="new"
        )
        self.assertEqual(self.used(self.claude()), {FIVE_HOURS: 3})

    def test_a_session_of_the_login_before_that_was_never_seen(self):
        self.claude_account(five=(10, HOUR), at=-HOUR)
        self.limits()
        self.usage_page(
            ".claude/.claude.json", five=(3, HOUR), login="new", seen_by="new"
        )
        self.statusline((84, 4 * HOUR), at=-MINUTE, session="old")
        self.assertEqual(self.used(self.claude()), {FIVE_HOURS: 3})
        self.statusline((85, 4 * HOUR), at=0, session="old, too")
        self.assertEqual(self.used(self.claude()), {FIVE_HOURS: 3})

        self.statusline((5, HOUR), at=MINUTE, session="old", api_time=2000)
        self.assertEqual(self.used(self.claude()), {FIVE_HOURS: 5, WEEK: 20})

    def test_a_session_that_went_on_just_before_another_login(self):
        for spent in (2000, 500):
            with self.subTest(spent=spent):
                self.claude_account(five=None, login="old", seen_by="old")
                self.statusline((80, 4 * HOUR), at=-3 * MINUTE, api_time=1000)
                self.limits()
                self.statusline((84, 4 * HOUR), at=-2 * MINUTE, api_time=spent)
                self.claude_account(five=(3, HOUR), login="new", seen_by="new")
                self.assertEqual(self.used(self.claude()), {FIVE_HOURS: 3})
                self.statusline((5, HOUR), api_time=spent + 1000)
                self.assertEqual(self.used(self.claude()), {FIVE_HOURS: 5, WEEK: 20})

    def test_another_login_while_a_slow_program_is_asked(self):
        self.claude_account(five=(80, HOUR), login="old", seen_by="old")
        self.antigravity()
        self.agy_answers(takes=2)
        self.limits()
        with ThreadPoolExecutor() as pool:
            slow = pool.submit(self.limits, "--ask", "antigravity")
            self.wait_until(self.started)
            self.claude_account(five=None, login="new", seen_by="new")
            for used, api_time in ((5, 1000), (6, 2000)):
                self.statusline((used, HOUR), api_time=api_time)
                self.limits()
            [account] = slow.result()["claude"]
        self.assertEqual(self.used(account), {FIVE_HOURS: 6, WEEK: 20})
        self.assertEqual(self.used(self.claude()), {FIVE_HOURS: 6, WEEK: 20})

    def test_a_link_that_now_points_to_another_account(self):
        for name, used in (("mine", 80), ("work", 3)):
            self.claude_account(name, five=(used, HOUR), login=name, seen_by=name)
        link = self.home / ".claude"
        link.symlink_to(self.home / "mine")
        self.statusline((81, 4 * HOUR), at=-MINUTE)
        self.assertEqual(self.used(self.claude())[FIVE_HOURS], 81)
        link.unlink()
        link.symlink_to(self.home / "work")
        self.assertEqual(self.used(self.claude()), {FIVE_HOURS: 3})
        self.statusline((7, HOUR), api_time=2000)
        self.assertEqual(self.used(self.claude())[FIVE_HOURS], 7)

    def test_a_config_that_is_gone_for_a_moment_is_not_another_login(self):
        self.claude_account(five=(10, HOUR), at=-HOUR)
        self.statusline((30, HOUR))
        self.limits()
        config = self.home / ".claude/.claude.json"
        content = config.read_text()
        config.write_text(content[:20])
        self.assertEqual(self.used(self.claude())[FIVE_HOURS], 30)
        config.write_text(content)
        self.assertEqual(self.used(self.claude())[FIVE_HOURS], 30)

    def test_two_configs_with_different_logins(self):
        extra = {"is_enabled": True, "used_credits": 900}
        self.claude_account(
            five=(83, 4 * HOUR), login="old", seen_by="old", extra_usage=extra
        )
        self.usage_page(".claude.json", five=(3, HOUR), login="new", seen_by="new")
        written = int(self.now) * 1_000_000_000 + 900_000
        os.utime(self.home / ".claude.json", ns=(written, written))
        for earlier in (HOUR * 1_000_000_000, 1000):
            at = written - earlier
            os.utime(self.home / ".claude/.claude.json", ns=(at, at))
            account = self.claude()
            self.assertEqual(
                (self.used(account), account["extra"]), ({FIVE_HOURS: 3}, None)
            )

    def test_the_higher_number_wins_when_both_came_at_once(self):
        for inside, outside in ((72, 5), (5, 72)):
            self.claude_account(five=(inside, HOUR), at=-MINUTE)
            self.usage_page(".claude.json", five=(outside, HOUR), at=-MINUTE)
            self.assertEqual(self.used(self.claude()), {FIVE_HOURS: 72})

    def test_extra_credit(self):
        extra = {
            "is_enabled": True,
            "used_credits": 1240,
            "monthly_limit": 5000,
            "utilization": 24.8,
            "decimal_places": 2,
            "currency": "USD",
        }
        self.claude_account(five=(100, HOUR), at=-2 * HOUR, extra_usage=extra)
        found = self.claude()["extra"]
        self.assertEqual(
            {key: found[key] for key in ("spent", "limit", "currency", "used")},
            {"spent": 12.4, "limit": 50, "currency": "USD", "used": 25},
        )
        self.assertAlmostEqual(found["at"] / 1000, self.now - 2 * HOUR, delta=1)

    def test_extra_credit_that_is_off_or_has_no_limit(self):
        for off in ({"is_enabled": False, "used_credits": 300}, {"used_credits": 0}):
            self.claude_account(five=(1, HOUR), extra_usage=off)
            self.assertIsNone(self.claude()["extra"])
        extra = {"is_enabled": True, "used_credits": 300, "monthly_limit": None}
        self.claude_account(five=(1, HOUR), extra_usage=extra)
        found = self.claude()["extra"]
        self.assertEqual(
            (found["spent"], found["limit"], found["used"]), (3, None, None)
        )

    def test_extra_credit_from_before_it_could_be_turned_off(self):
        extra = {"used_credits": 14494, "monthly_limit": 17000, "utilization": 85.25}
        self.claude_account(five=(1, HOUR), extra_usage=extra)
        found = self.claude()["extra"]
        self.assertEqual(
            (found["spent"], found["limit"], found["used"]), (144.94, 170, 85)
        )

    def test_extra_credit_of_a_team(self):
        spend = {
            "enabled": True,
            "used": {"amount_minor": 1240, "currency": "USD", "exponent": 2},
            "limit": {"amount_minor": 5000, "currency": "USD", "exponent": 2},
            "percent": 25,
        }
        self.claude_account(five=(1, HOUR), spend=spend)
        found = self.claude()["extra"]
        self.assertEqual(
            (found["spent"], found["limit"], found["used"]), (12.4, 50, 25)
        )


class CodexTest(Computer):
    def test_numbers_come_from_the_newest_records_of_each_account(self):
        self.codex_account()
        self.codex_account(".codex-work")
        self.rollout((WEEK, 90, DAY), at=-3 * HOUR)
        self.rollout((WEEK, 34.4, 4 * DAY), at=-26 * MINUTE)
        self.rollout((WEEK, 55, DAY), at=-HOUR, account=".codex-work", plan="business")
        mine, work = self.limits()["codex"]
        self.assertEqual((self.used(mine), mine["plan"]), ({WEEK: 34}, "plus"))
        self.assertEqual((self.used(work), work["plan"]), ({WEEK: 55}, "business"))
        self.assertAlmostEqual(mine["at"] / 1000, self.now - 26 * MINUTE, delta=1)
        self.assertEqual(self.started(), [])

    def test_a_plan_with_two_windows(self):
        self.codex_account()
        self.rollout((FIVE_HOURS, 20, HOUR), at=-MINUTE, secondary=(WEEK, 30, DAY))
        self.assertEqual(
            self.used(self.limits()["codex"][0]), {FIVE_HOURS: 20, WEEK: 30}
        )

    def test_the_limit_of_another_model_is_not_the_quota(self):
        self.codex_account()
        self.rollout((WEEK, 34, DAY), at=-HOUR)
        self.rollout((WEEK, 2, DAY), at=-MINUTE, limit_id="codex_other")
        self.assertEqual(self.used(self.limits()["codex"][0]), {WEEK: 34})

    def test_the_higher_number_wins_when_two_conversations_got_theirs_at_once(self):
        self.codex_account()
        for first, second in ((72, 5), (5, 72)):
            self.rollout((FIVE_HOURS, 5, HOUR), at=-HOUR, secondary=(WEEK, first, DAY))
            [file] = self.home.glob(".codex/sessions/*/*/*/rollout-??????????.jsonl")
            os.replace(file, file.with_name("rollout-other.jsonl"))
            self.rollout(
                (FIVE_HOURS, 88, HOUR), at=-HOUR, secondary=(WEEK, second, DAY)
            )
            self.assertEqual(
                self.used(self.limits()["codex"][0]), {FIVE_HOURS: 88, WEEK: 72}
            )

    def test_a_plan_in_another_format_is_not_shown(self):
        self.codex_account()
        self.rollout((WEEK, 34, DAY), at=-HOUR, plan={"name": "plus"})
        [account] = self.limits()["codex"]
        self.assertEqual((account["plan"], self.used(account)), (None, {WEEK: 34}))

    def test_nothing_known_is_not_filled_in(self):
        self.codex_account()
        [account] = self.limits()["codex"]
        nothing = ("at", "plan", "model", "effort", "resets", "tokensToday")
        self.assertEqual([account[key] for key in nothing], [None] * len(nothing))
        self.assertEqual(account["windows"], [])

    def test_the_model_comes_from_the_settings_of_the_account(self):
        self.codex_account()
        self.write(
            ".codex/config.toml",
            '# model = "old"\nreview_model = "other"\nmodel = "gpt-6.1-sol"\n'
            'model_reasoning_effort = "high"\n[profiles.x]\nmodel = "wrong"\n',
        )
        self.codex_account(".codex-work")
        self.write(".codex-work/config.toml", '[profiles.x]\nmodel = "wrong"\n')
        mine, work = self.limits()["codex"]
        self.assertEqual((mine["model"], mine["effort"]), ("gpt-6.1-sol", "high"))
        self.assertEqual((work["model"], work["effort"]), (None, None))

    def test_tokens_of_today_start_at_local_midnight(self):
        self.codex_account()
        midnight = int(midnight_in_taipei())
        with sqlite3.connect(self.home / ".codex/state_5.sqlite") as records:
            records.execute("CREATE TABLE threads(id, tokens_used, updated_at)")
            records.executemany(
                "INSERT INTO threads VALUES (?, ?, ?)",
                [("a", 10, midnight), ("b", 5, midnight + 1), ("c", 100, midnight - 1)],
            )
        records.close()
        [account] = self.limits()["codex"]
        self.assertEqual((account["tokensToday"], account["turnsToday"]), (15, 2))

    def test_asking_gets_newer_numbers_for_every_account_and_keeps_them(self):
        self.codex_account()
        self.codex_account(".codex-work")
        self.rollout((WEEK, 30, 4 * DAY), at=-HOUR)
        self.codex_answers(34, resets=1)
        self.codex_answers(55, account=".codex-work")
        mine, work = self.limits("--ask", "codex")["codex"]
        self.assertEqual((self.used(mine), mine["resets"]), ({WEEK: 34}, 1))
        self.assertEqual(self.used(work), {WEEK: 55})
        self.assertEqual(sorted(self.started()), ["codex .codex", "codex .codex-work"])
        self.assertLess(time.time() - mine["at"] / 1000, 10)

        self.assertEqual(self.used(self.limits()["codex"][0]), {WEEK: 34})
        self.assertEqual(len(self.started()), 2)

    def test_a_reply_after_asking_is_newer(self):
        self.codex_account()
        self.codex_answers(34)
        self.limits("--ask", "codex")
        self.rollout((WEEK, 36, 4 * DAY), at=MINUTE)
        self.assertEqual(self.used(self.limits()["codex"][0]), {WEEK: 36})

    def test_answers_belong_to_the_folder_and_not_to_its_name(self):
        for name in ("mine", "work"):
            self.codex_account(name)
        self.codex_answers(17, account="mine", resets=2)
        link = self.home / ".codex"
        link.symlink_to(self.home / "mine")
        self.assertEqual(self.limits("--ask", "codex")["codex"][0]["resets"], 2)
        link.unlink()
        link.symlink_to(self.home / "work")
        [account] = self.limits()["codex"]
        self.assertEqual((account["windows"], account["resets"]), ([], None))

    def test_free_resets_are_gone_with_the_plan(self):
        self.codex_account()
        self.codex_answers(17, resets=2)
        self.assertEqual(self.limits("--ask", "codex")["codex"][0]["resets"], 2)
        self.rollout((WEEK, 20, 4 * DAY), at=MINUTE)
        self.assertEqual(self.limits()["codex"][0]["resets"], 2)
        self.rollout((WEEK, 1, 6 * DAY), at=2 * MINUTE, plan="business")
        self.assertIsNone(self.limits()["codex"][0]["resets"])

    def test_an_answer_that_is_saved_late_does_not_replace_a_newer_one(self):
        self.codex_account()
        self.antigravity()
        self.agy_answers(takes=2)
        self.codex_answers(17)
        with ThreadPoolExecutor() as pool:
            slow = pool.submit(
                self.limits, "--ask", "codex", "--ask", "antigravity", "--now"
            )
            self.wait_until((self.home / ".codex/answered").exists)
            self.codex_answers(67)
            self.limits("--ask", "codex")
            slow.result()
        self.assertEqual(self.used(self.limits()["codex"][0]), {WEEK: 67})

    def test_codex_that_fails_or_never_answers_leaves_the_last_numbers(self):
        self.codex_account()
        self.rollout((WEEK, 30, 4 * DAY), at=-HOUR)
        self.codex_answers(0, error={"code": -1, "message": "not signed in"})
        self.assertEqual(
            self.used(self.limits("--ask", "codex")["codex"][0]), {WEEK: 30}
        )

        # Like the npm package: a launcher whose child holds the pipes
        self.program("codex", "#!/bin/sh\nsleep 20\nexit 0\n")
        started = time.monotonic()
        [account] = self.limits("--ask", "codex")["codex"]
        self.assertLess(time.monotonic() - started, 8)
        self.assertEqual(self.used(account), {WEEK: 30})
        self.assertAlmostEqual(account["at"] / 1000, self.now - HOUR, delta=1)

    def test_codex_that_is_not_installed(self):
        self.codex_account()
        self.assertEqual(self.limits("--ask", "codex")["codex"][0]["windows"], [])


class CodexTerminalTest(Computer):
    """Which account a running Codex uses, by the files it has open."""

    def setUp(self):
        super().setUp()
        self.codex_account()
        self.codex_account(".codex-work")
        self.program("lsof", LSOF.format(log=self.log, home=self.home))

    def account_of(self, *lines):
        self.write("lsof-answer", "\n".join(lines) + "\n")
        found = self.limits("--codex-terminal", str(os.getpid()))["codexTerminal"]
        return found and Path(found).name

    def opened(self, name, descriptor="12"):
        return f"f{descriptor}\nn{self.home}/{name}"

    def test_the_account_of_the_terminal(self):
        me = f"p{os.getpid()}"
        for file in (".codex-work/log/codex-tui.log", ".codex-work/logs_2.sqlite-wal"):
            lines = (me, "f0\nn/dev/ttys001", self.opened(file))
            self.assertEqual(self.account_of(*lines), ".codex-work")
        self.assertEqual(
            self.account_of(me, self.opened(".codex/state_5.sqlite")), ".codex"
        )

    def test_a_launcher_whose_child_has_the_files_open(self):
        self.assertEqual(
            self.account_of(
                f"p{os.getpid()}",
                "f0\nn/dev/null",
                "p999999",
                self.opened(".codex-work/state_5.sqlite"),
            ),
            ".codex-work",
        )

    def test_working_in_the_folder_of_another_account(self):
        for elsewhere in (
            self.opened(".codex/skills", "cwd"),
            self.opened(".codex/sessions/2026", "cwd"),
            self.opened(".codex/skills/notes.md", "5"),
            self.opened(".codex/log/notes.txt", "1"),
        ):
            self.assertEqual(
                self.account_of(
                    f"p{os.getpid()}",
                    elsewhere,
                    "p999999",
                    self.opened(".codex-work/state_5.sqlite"),
                ),
                ".codex-work",
            )

    def test_codex_itself_counts_more_than_what_it_runs(self):
        self.assertEqual(
            self.account_of(
                "p999999",
                self.opened(".codex/state_5.sqlite"),
                f"p{os.getpid()}",
                self.opened(".codex-work/state_5.sqlite"),
            ),
            ".codex-work",
        )

    def test_an_account_that_cannot_be_told(self):
        me = f"p{os.getpid()}"
        self.assertIsNone(self.account_of(me, "f0\nn/dev/ttys001"))
        both = [self.opened(f"{name}/a.sqlite") for name in (".codex", ".codex-work")]
        self.assertIsNone(self.account_of(me, *both))
        self.assertIsNone(
            self.account_of(me, self.opened(".codex-worker/state_5.sqlite"))
        )
        self.assertIsNone(self.limits("--codex-terminal", "99999999")["codexTerminal"])


class AntigravityTest(Computer):
    def setUp(self):
        super().setUp()
        self.antigravity()

    def groups(self, *options):
        groups = self.limits(*options)["antigravity"]["groups"]
        return {group["label"]: (group["active"], self.used(group)) for group in groups}

    def test_the_quota_of_each_group_of_models(self):
        self.agy_answers()
        self.assertEqual(
            self.groups("--ask", "antigravity"),
            {
                "Gemini": (True, {FIVE_HOURS: 12, WEEK: 8}),
                "GPT/Claude": (False, {WEEK: 3}),
                "Argon": (False, {WEEK: 50}),
            },
        )
        found = self.limits()["antigravity"]
        self.assertEqual(
            (found["model"], found["effort"]), ("Gemini 3.8 Flash", "Medium")
        )
        self.assertEqual(self.started(), ["agy -p /usage --output-format json"])

    def test_the_active_group_follows_the_chosen_model(self):
        self.agy_answers()
        self.limits("--ask", "antigravity")
        for model, label in (
            ("Gemini 4 Argon (Medium)", "Argon"),
            ("Claude Sonnet 4.6 (Thinking)", "GPT/Claude"),
            ("o3 (High)", "GPT/Claude"),
            ("o4-mini", "GPT/Claude"),
            ("Gemini 3.1 Pro (High)", "Gemini"),
        ):
            self.antigravity(model)
            active = [
                name for name, (is_active, _) in self.groups().items() if is_active
            ]
            self.assertEqual(active, [label])

    def test_a_model_that_was_never_chosen_is_not_guessed(self):
        self.write(".gemini/antigravity-cli/settings.json", {})
        self.agy_answers()
        found = self.limits("--ask", "antigravity")["antigravity"]
        self.assertEqual((found["model"], found["effort"]), (None, None))
        self.assertFalse(any(group["active"] for group in found["groups"]))

    def test_it_is_asked_at_most_every_five_minutes(self):
        self.agy_answers(12)
        self.assertTrue(self.limits()["antigravity"]["due"])
        self.assertEqual(self.started(), [])
        self.limits("--ask", "antigravity")
        self.agy_answers(20)
        self.assertFalse(self.limits()["antigravity"]["due"])
        self.assertEqual(
            self.groups("--ask", "antigravity")["Gemini"][1][FIVE_HOURS], 12
        )
        self.assertEqual(len(self.started()), 1)

        self.assertEqual(
            self.groups("--ask", "antigravity", "--now")["Gemini"][1][FIVE_HOURS], 20
        )
        self.assertEqual(len(self.started()), 2)

    def test_two_mods_asking_at_once_start_it_once(self):
        self.agy_answers(takes=1)
        with ThreadPoolExecutor() as pool:
            list(pool.map(lambda _: self.limits("--ask", "antigravity"), range(4)))
        self.assertEqual(len(self.started()), 1)

    def test_a_try_that_another_mod_just_started_counts(self):
        self.agy_answers()
        saved = ".cache/herdr/agent-limits.json"
        for tried, is_due in ((1, False), (DAY, True)):
            tried_at = int((time.time() + tried) * 1000)
            self.write(saved, {"antigravity": {"triedAt": tried_at}})
            self.assertEqual(self.limits()["antigravity"]["due"], is_due)

    def test_answers_without_numbers_leave_the_last_ones(self):
        self.agy_answers(12)
        first = self.limits("--ask", "antigravity")["antigravity"]
        answer = (self.home / "agy-answer.json").read_text()
        empty = {"command": {"data": {"groups": [{"name": "Gemini Models"}]}}}
        for text, code in ((answer.replace("0.88", "0.5"), 1), (json.dumps(empty), 0)):
            self.write("other.json", text)
            self.program(
                "agy", f'#!/bin/sh\ncat "{self.home}/other.json"\nexit {code}\n'
            )
            found = self.limits("--ask", "antigravity", "--now")["antigravity"]
            self.assertEqual(
                (found["groups"], found["at"]), (first["groups"], first["at"])
            )

    def test_a_failure_leaves_the_last_numbers_and_waits_too(self):
        self.agy_answers(12)
        first = self.limits("--ask", "antigravity")["antigravity"]
        self.program("agy", f'#!/bin/sh\necho agy >> "{self.log}"\nexit 1\n')
        found = self.limits("--ask", "antigravity", "--now")["antigravity"]
        self.assertEqual((found["groups"], found["at"]), (first["groups"], first["at"]))
        self.assertFalse(found["due"])

    def test_agy_that_is_not_installed(self):
        found = self.limits("--ask", "antigravity")["antigravity"]
        self.assertEqual(
            (found["groups"], found["at"], found["due"]), ([], None, False)
        )

    def test_steps_of_today_start_at_local_midnight(self):
        def moment(seconds):
            return iso(midnight_in_taipei() + seconds).replace(
                "+00:00", ".824095+00:00"
            )

        file = self.home / ".gemini/antigravity-cli/conversation_summaries.db"
        with sqlite3.connect(file) as records:
            records.execute(
                "CREATE TABLE conversation_summaries"
                "(conversation_id, step_count, last_modified_time)"
            )
            records.executemany(
                "INSERT INTO conversation_summaries VALUES (?, ?, ?)",
                [("a", 10, moment(1)), ("b", 5, moment(60)), ("c", 100, moment(-1))],
            )
        records.close()
        found = self.limits()["antigravity"]
        self.assertEqual((found["stepsToday"], found["sessionsToday"]), (15, 2))


class PrivacyTest(Computer):
    def everything(self):
        self.claude_account(five=(42, HOUR))
        self.claude_account(".claude-work")
        self.write(".claude/.credentials.json", "secret")
        self.statusline((43, HOUR))
        self.codex_account()
        self.rollout((WEEK, 34, DAY), at=-HOUR)
        self.write(".codex/auth.json", "secret")
        self.codex_answers(35)
        self.antigravity()
        self.agy_answers()

    def test_no_login_is_read_and_nothing_is_sent(self):
        self.everything()
        watched = self.run_script(
            "--ask",
            "codex",
            "--ask",
            "antigravity",
            before=(sys.executable, "-B", "-c", WATCH),
        )
        events = watched.stderr.splitlines()
        opened = [event for event in events if event.startswith("open ")]
        self.assertTrue(any(".claude.json" in event for event in opened))
        for login in ("auth.json", ".credentials.json"):
            self.assertFalse([event for event in opened if login in event])
        self.assertFalse([event for event in events if event.startswith("socket.")])
        programs = {
            Path(event.split()[1]).name
            for event in events
            if event.startswith("subprocess.")
        }
        self.assertEqual(programs, {"codex", "agy"})
        self.assertEqual(
            sorted(line.split()[0] for line in self.started()), ["agy", "codex"]
        )

    def test_reading_starts_no_program(self):
        self.everything()
        self.limits()
        self.assertEqual(self.started(), [])

    def test_what_it_saves_is_only_for_this_user_and_names_nobody(self):
        self.everything()
        self.usage_page(
            ".claude/.claude.json", five=(42, HOUR), login="id-1234", seen_by="id-1234"
        )
        self.limits("--ask", "codex", "--ask", "antigravity")
        saved = self.home / ".cache/herdr/agent-limits.json"
        self.assertEqual(saved.stat().st_mode & 0o777, 0o600)
        self.assertNotIn("id-1234", saved.read_text())


class BrokenRecordsTest(Computer):
    def test_a_broken_record_only_empties_its_own_card(self):
        self.claude_account()
        self.claude_account(".claude-work", five=(30, HOUR))
        self.codex_account()
        self.codex_account(".codex-work")
        self.rollout((WEEK, 55, DAY), at=-HOUR, account=".codex-work")
        self.antigravity()
        self.write(".claude/.claude.json", '{"cachedUsageUtilization": {"util')
        self.write(".codex/sessions/2026/12/30/rollout-1.jsonl", '"rate_limits" {{{\n')
        self.write(".codex/state_5.sqlite", "not a database")
        self.write(".codex/config.toml", "model = [")
        self.write(".gemini/antigravity-cli/settings.json", "{{{")
        self.write(".gemini/antigravity-cli/conversation_summaries.db", "nope")
        limits = self.limits()
        mine, work = limits["claude"]
        self.assertEqual((self.used(mine), self.used(work)), ({}, {FIVE_HOURS: 30}))
        mine, work = limits["codex"]
        self.assertEqual((self.used(mine), self.used(work)), ({}, {WEEK: 55}))
        self.assertIsNone(mine["tokensToday"])
        self.assertEqual(limits["antigravity"]["groups"], [])

    def test_a_format_that_changed_counts_as_no_numbers(self):
        self.claude_account(".claude-work", five=(30, HOUR))
        for changed in (
            [],
            {"cachedUsageUtilization": "42%"},
            {"cachedUsageUtilization": {"utilization": {"five_hour": 42}}},
            {
                "cachedUsageUtilization": {
                    "utilization": {"five_hour": {"utilization": "a lot"}}
                }
            },
        ):
            self.claude_account()
            self.write(".claude/.claude.json", changed)
            self.write(
                ".cache/herdr/claude-statusline.json",
                {"rate_limits": 7, "transcript_path": 7},
            )
            mine, work = self.limits()["claude"]
            self.assertEqual(
                (self.used(mine), self.used(work)), ({}, {FIVE_HOURS: 30}), changed
            )

    def test_saved_numbers_that_are_broken_are_replaced(self):
        self.claude_account()
        for broken in ("{{{", "[]", '{"claude": 5, "codex": [], "antigravity": "x"}'):
            self.write(".cache/herdr/agent-limits.json", broken)
            self.statusline((43, HOUR), session=broken)
            self.assertEqual(self.used(self.claude()), {FIVE_HOURS: 43, WEEK: 20})


if __name__ == "__main__":
    unittest.main()
