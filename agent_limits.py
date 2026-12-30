#!/usr/bin/env python3
"""Prints how much of its quota every Claude Code, Codex and Antigravity account has used.

The numbers are the ones the agents already keep on this computer. This never reads a password
or token. Only --ask gets newer numbers, by running the agent's own program.
"""

from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
import re
import shutil
import signal
import sqlite3
import subprocess
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

# Moments are in milliseconds, as in JavaScript, and lengths of windows in minutes, as in Codex
MINUTE = 60_000
FIVE_HOURS = 5 * 60
WEEK = 7 * 24 * 60

CACHE = ".cache/herdr"
STATUSLINE = f"{CACHE}/claude-statusline.json"
SAVED = f"{CACHE}/agent-limits.json"
KEPT_SESSIONS = 50

CODEX_LIMIT = "codex"
CODEX_SECONDS = 3
CODEX_RECORD = re.compile(
    r"/(?:log/codex-[^/]+\.log"
    r"|sessions/.+/rollout-[^/]+\.jsonl"
    r"|(?:sqlite/)?[^/]+\.sqlite(?:-\w+)?)"
)
ROLLOUT_TAIL = 512 * 1024
NEWEST_ROLLOUTS = 3

ANTIGRAVITY = ".gemini/antigravity-cli"
ANTIGRAVITY_SECONDS = 8
ANTIGRAVITY_EVERY = 5 * MINUTE


def unless_broken(read, *args, otherwise=None):
    """None of these records has a published format. One that can't be read is no record."""
    try:
        return read(*args)
    except Exception:
        return otherwise


def read_json(path):
    found = unless_broken(lambda: json.loads(path.read_text(encoding="utf-8")))
    return found if isinstance(found, dict) else {}


def current_time():
    return int(time.time() * 1000)


def milliseconds(moment):
    if not moment:
        return None
    if isinstance(moment, (int, float)):
        return int(moment * 1000)
    # Python 3.9, which comes with macOS, knows neither Z nor nanoseconds
    text = re.sub(r"(\.\d{6})\d+", r"\1", moment.replace("Z", "+00:00"))
    return int(datetime.fromisoformat(text).timestamp() * 1000)


def written(path):
    return path.stat().st_mtime_ns


def modified(path):
    return written(path) // 1_000_000


def last_modified(paths):
    return max(
        (unless_broken(modified, path, otherwise=0) for path in paths), default=0
    )


def is_inside(file, account):
    return any(file.startswith(f"{folder}/") for folder in account["folders"])


def accounts(home, tool, records):
    """Every folder like ~/.claude-work that has records. Two names for one folder are one account."""
    found = {}
    for folder in sorted(home.glob(f"{tool}*")):
        if (folder / records).is_dir():
            found.setdefault(folder.resolve(), []).append(str(folder))
    return [
        {
            "name": account_name(Path(names[0]).name, tool),
            "folder": names[0],
            "folders": list(dict.fromkeys([*names, str(folder)])),
            # What is remembered belongs to the folder: a link can point elsewhere tomorrow
            "real": str(folder),
        }
        for folder, names in found.items()
    ]


def account_name(folder, tool):
    if folder == tool:
        return ""
    return folder[len(tool) + 1 :] if folder[len(tool)] == "-" else folder.lstrip(".")


def update_saved(home, change):
    """Two mods can run this at the same moment, so they take turns."""
    store = home / SAVED
    store.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with open(store.with_suffix(".lock"), "w") as turn:
        fcntl.flock(turn, fcntl.LOCK_EX)
        saved = {k: v for k, v in read_json(store).items() if isinstance(v, dict)}
        before = json.dumps(saved)
        change(saved)
        after = json.dumps(saved)
        if after != before:
            unfinished = store.with_suffix(".new")
            private = os.open(unfinished, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with open(private, "w") as file:
                file.write(after)
            unfinished.replace(store)
    return saved


def keep_newer(answers, name, answer):
    """Someone who asked later may have saved an answer first."""
    if answer["at"] >= (answers.get(name) or {}).get("at", 0):
        answers[name] = answer


# Windows


def window(minutes, used, resets_at, at, since):
    """A percentage that was received at some moment between since and at."""
    return {
        "minutes": int(minutes),
        "used": round(used),
        "resetsAt": milliseconds(resets_at),
        "at": at,
        "since": since,
    }


def end(item):
    # A window has no reset time until it starts, and it starts with the next message
    return item["resetsAt"] or item["at"] + item["minutes"] * MINUTE


def newer(known, found):
    """Usage can also go down within a window, so the higher one is only a last resort."""
    if abs(end(known) - end(found)) > MINUTE:
        return max(known, found, key=end)
    if found["at"] != known["at"]:
        if found["since"] >= known["at"]:
            return found
        if known["since"] >= found["at"]:
            return known
    return max(known, found, key=lambda item: (item["used"], item["at"]))


def newest(windows):
    best = {}
    for item in windows:
        known = best.get(item["minutes"])
        best[item["minutes"]] = newer(known, item) if known else item
    return sorted(best.values(), key=lambda item: item["minutes"])


def shown(windows, now):
    """A number means nothing any more once its window has reset."""
    valid = [item for item in windows if end(item) > now]
    return {
        "at": min((item["at"] for item in valid or windows), default=None),
        "windows": [
            {
                "minutes": item["minutes"],
                "used": item["used"] if item in valid else None,
                "resetsAt": item["resetsAt"],
                "endsAt": end(item),
            }
            for item in windows
        ],
    }


# Claude Code


def claude_windows(limits, percentage, at, since):
    return [
        window(
            minutes, limits[name][percentage], limits[name].get("resets_at"), at, since
        )
        for name, minutes in (("five_hour", FIVE_HOURS), ("seven_day", WEEK))
        if (limits.get(name) or {}).get(percentage) is not None
    ]


def login(config):
    return (config.get("oauthAccount") or {}).get("accountUuid")


def usage_page(config):
    """What Claude Code keeps from the last time /usage was open, unless another account was
    signed in then."""
    page = config.get("cachedUsageUtilization") or {}
    seen_by = page.get("accountUuid")
    if seen_by and seen_by != login(config):
        return [], None
    usage, at = page.get("utilization") or {}, page.get("fetchedAtMs") or 0
    extra = unless_broken(extra_credit, usage, at)
    return claude_windows(usage, "utilization", at, at), extra


def is_on(flag, spent):
    # Older records only have what was spent
    return bool(spent) if flag is None else flag


def extra_credit(usage, at):
    extra, spend = usage.get("extra_usage") or {}, usage.get("spend") or {}
    if is_on(extra.get("is_enabled"), extra.get("used_credits")):
        places = extra.get("decimal_places")
        places = 2 if places is None else places
        spent, limit = (
            {"amount_minor": extra.get(name), "exponent": places}
            for name in ("used_credits", "monthly_limit")
        )
        currency, used = extra.get("currency"), extra.get("utilization")
    elif is_on(spend.get("enabled"), (spend.get("used") or {}).get("amount_minor")):
        spent, limit = spend.get("used") or {}, spend.get("limit") or {}
        currency, used = spent.get("currency"), spend.get("percent")
    else:
        return None
    return {
        "spent": amount(spent) or 0,
        "limit": amount(limit),
        "currency": currency or "USD",
        "used": None if used is None else round(used),
        "at": at,
    }


def amount(money):
    minor = money.get("amount_minor")
    return None if minor is None else minor / 10 ** money.get("exponent", 2)


def received_since(sessions, status, at, switched):
    """A session that spent more API time got an answer after we last saw it. One that didn't
    is only writing its old numbers again: None. After another login that can also be the
    first thing we see of a session."""
    session = status.get("session_id")
    spent = (status.get("cost") or {}).get("total_api_duration_ms")
    if not session or spent is None:
        return None if switched else 0
    before = sessions.get(session)
    sessions[session] = {"spent": spent, "at": at}
    if not before:
        return None if switched else 0
    if spent < before["spent"]:
        return 0
    return before["at"] if spent > before["spent"] else None


def follow_logins(claude, saved):
    """After another login, or when a link like ~/.claude points to another account, nothing
    that a session wrote before counts."""
    before, pointed = saved.get("claude") or {}, saved.get("folders") or {}
    saved["claude"], saved["folders"] = {**before}, {**pointed}
    for account in claude:
        real = account["real"]
        known = {"login": None, "switched": False, "windows": [], "sessions": {}}
        known.update(before.get(real) or {})
        login = account["login"] or known["login"]
        if known["login"] not in (None, login):
            known.update(switched=True, windows=[], sessions={})
        if any(pointed.get(name, real) != real for name in account["folders"]):
            known.update(switched=True, sessions={})
        saved["claude"][real] = {**known, "login": login}
        saved["folders"].update(dict.fromkeys(account["folders"], real))


def follow_statusline(home, claude, saved):
    """Every session of every account writes to this one file, so remember what it said."""
    file = home / STATUSLINE
    at, status = modified(file), read_json(file)
    transcript = status.get("transcript_path")
    account = next(account for account in claude if is_inside(transcript, account))
    known = saved["claude"][account["real"]]
    sessions = dict(known["sessions"])
    since = received_since(sessions, status, at, known["switched"])
    if since is not None:
        found = claude_windows(status["rate_limits"], "used_percentage", at, since)
        known["windows"] = newest([*known["windows"], *found])
    recent = sorted(sessions.items(), key=lambda entry: entry[1]["at"])[-KEPT_SESSIONS:]
    known["sessions"] = dict(recent)


def claude_configs(home, folder):
    """The default account has two places for its config. The one written last tells who is
    signed in, and the other one only counts when it says the same."""
    files = [folder / ".claude.json"]
    if folder.name == ".claude":
        files.append(home / ".claude.json")
    files.sort(key=lambda file: unless_broken(written, file, otherwise=0), reverse=True)
    configs = [
        (unless_broken(login, config), config) for config in map(read_json, files)
    ]
    current = next((who for who, _ in configs if who), None)
    return current, [config for who, config in configs if who == current]


def claude_accounts(home):
    found = accounts(home, ".claude", "projects")
    for account in found:
        current, account["configs"] = claude_configs(home, Path(account["folder"]))
        # Only to notice that it changed, so don't keep who it is
        account["login"] = (
            current and hashlib.sha256(str(current).encode()).hexdigest()[:16]
        )
    return found


def claude_numbers(account, saved, now):
    pages = [
        unless_broken(usage_page, config, otherwise=([], None))
        for config in account["configs"]
    ]
    known = (saved.get("claude") or {}).get(account["real"]) or {}
    remembered = known.get("windows") or []
    folder = Path(account["folder"])
    windows = newest([*remembered, *(item for page, _ in pages for item in page)])
    extras = [extra for _, extra in pages if extra]
    return {
        **shown(windows, now),
        "usedAt": last_modified([folder / "history.jsonl", *folder.glob("projects/*")]),
        "extra": max(extras, key=lambda extra: extra["at"], default=None),
    }


# Codex


def codex_report(limits, names, at):
    limit_id, plan, minutes, used, resets_at = names
    if limits.get(limit_id) not in (None, CODEX_LIMIT):
        return None
    windows = [
        window(item[minutes], item[used], item.get(resets_at), at, at)
        for item in (limits.get("primary"), limits.get("secondary"))
        if item
    ]
    name = limits.get(plan) if isinstance(limits.get(plan), str) else None
    return {"at": at, "plan": name, "windows": windows} if windows else None


def codex_record(line):
    row = json.loads(line)
    names = ("limit_id", "plan_type", "window_minutes", "used_percent", "resets_at")
    limits = row["payload"]["rate_limits"]
    return codex_report(limits, names, milliseconds(row["timestamp"]))


def codex_rollout(path):
    """The last numbers in the record of one conversation."""
    with path.open("rb") as file:
        file.seek(max(0, path.stat().st_size - ROLLOUT_TAIL))
        lines = file.read().splitlines()
    found = (
        unless_broken(codex_record, line)
        for line in reversed(lines)
        if b'"rate_limits"' in line
    )
    return next(filter(None, found), None)


def codex_settings(folder):
    text = (folder / "config.toml").read_text(encoding="utf-8")
    top = re.split(r"^\s*\[", text, maxsplit=1, flags=re.M)[0]
    found = dict(re.findall(r"^(\w+)\s*=\s*[\"']([^\"']+)[\"']", top, flags=re.M))
    return found.get("model"), found.get("model_reasoning_effort")


def query(file, sql, *args):
    records = sqlite3.connect(f"{file.as_uri()}?mode=ro", uri=True, timeout=1)
    try:
        return records.execute(sql, args).fetchone()
    finally:
        records.close()


def local_midnight():
    return datetime.now().replace(hour=0, minute=0, second=0, microsecond=0).timestamp()


def codex_today(folder):
    sql = "SELECT COALESCE(SUM(tokens_used), 0), COUNT(id) FROM threads WHERE updated_at >= ?"
    return query(folder / "state_5.sqlite", sql, int(local_midnight()))


def last_report(reports):
    """With the higher numbers when more than one came at that moment."""
    at = max(report["at"] for report in reports)
    last = [report for report in reports if report["at"] == at]
    windows = newest(item for report in last for item in report["windows"])
    return {**last[0], "windows": windows}


def codex_numbers(account, saved, now):
    folder = Path(account["folder"])
    rollouts = sorted(
        folder.glob("sessions/*/*/*/rollout-*.jsonl"),
        key=lambda path: last_modified([path]),
        reverse=True,
    )
    answer = (saved.get("codex") or {}).get(account["real"])
    found = [unless_broken(codex_rollout, path) for path in rollouts[:NEWEST_ROLLOUTS]]
    reports = list(filter(None, [answer, *found]))
    report = last_report(reports) if reports else {}
    nothing = (None, None)
    model, effort = unless_broken(codex_settings, folder, otherwise=nothing)
    tokens, turns = unless_broken(codex_today, folder, otherwise=nothing)
    return {
        **shown(report.get("windows") or [], now),
        "usedAt": last_modified(rollouts[:1]),
        "plan": report.get("plan"),
        "resets": (
            answer["resets"] if answer and answer["plan"] == report["plan"] else None
        ),
        "model": model,
        "effort": effort,
        "tokensToday": tokens,
        "turnsToday": turns,
    }


def end_with_children(process):
    # The npm package is a launcher: its child holds the pipes and outlives a plain kill
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):  # macOS, when only zombies are left
        pass


def ask_codex(account):
    """OpenAI documents this request for other apps. Codex signs in by itself."""
    requests = (
        ("initialize", {"clientInfo": {"name": "herdr", "version": "1.0.0"}}),
        ("account/rateLimits/read", {}),
    )
    process = subprocess.Popen(
        ["codex", "app-server", "--stdio"],
        env={**os.environ, "CODEX_HOME": account["folder"]},
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        start_new_session=True,
    )
    # Ending it also ends the loop below, even when it never answers
    deadline = threading.Timer(CODEX_SECONDS, end_with_children, [process])
    deadline.start()
    try:
        for number, (method, params) in enumerate(requests, 1):
            request = {
                "jsonrpc": "2.0",
                "id": number,
                "method": method,
                "params": params,
            }
            process.stdin.write(json.dumps(request) + "\n")
        process.stdin.flush()
        for line in process.stdout:
            answer = unless_broken(json.loads, line, otherwise={})
            if answer.get("id") == len(requests):
                return codex_answer(answer["result"])
    finally:
        deadline.cancel()
        end_with_children(process)
        process.communicate()
    return None


def codex_answer(result):
    names = ("limitId", "planType", "windowDurationMins", "usedPercent", "resetsAt")
    by_limit = result.get("rateLimitsByLimitId") or {}
    limits = by_limit.get(CODEX_LIMIT) or result["rateLimits"]
    report = codex_report(limits, names, current_time())
    resets = (result.get("rateLimitResetCredits") or {}).get("availableCount")
    return report and {**report, "resets": resets}


def is_record(file, account):
    return any(
        file.startswith(folder) and CODEX_RECORD.fullmatch(file[len(folder) :])
        for folder in account["folders"]
    )


def codex_account_of(pid, codex):
    """A running Codex keeps its records open. Anything else in the folder of an account can
    also be something it works on."""
    lsof = shutil.which("lsof") or "/usr/sbin/lsof"
    done = subprocess.run(
        [lsof, "-nP", "-g", str(os.getpgid(pid)), "-Fpn"],
        capture_output=True,
        text=True,
        timeout=5,
    )
    files, process = {}, None
    for line in done.stdout.splitlines():
        kind, value = line[:1], line[1:]
        if kind == "p":
            process = int(value)
        elif kind == "n":
            files.setdefault(process, []).append(value)

    def owners(opened):
        return {a["folder"] for a in codex for file in opened if is_record(file, a)}

    found = owners(files.get(pid, [])) or owners(sum(files.values(), []))
    return found.pop() if len(found) == 1 else None


# Antigravity


def pool(name):
    """Which group of models shares a quota."""
    name = name.lower()
    if "argon" in name:
        return "Argon"
    if re.search(r"claude|opus|sonnet|gpt|\bo[134]\b", name):
        return "GPT/Claude"
    return "Gemini"


def antigravity_program(home):
    # An app that wasn't started from a terminal may not have this folder in its PATH
    program = shutil.which("agy") or str(home / ".local/bin/agy")
    return program if os.access(program, os.X_OK) else None


def is_due(saved, now):
    # Someone else may have tried a moment after our now
    return abs(now - (saved.get("triedAt") or 0)) >= ANTIGRAVITY_EVERY


def ask_antigravity(home, at_once):
    program = antigravity_program(home)
    turn = []

    def take_turn(saved):
        mine, now = saved.setdefault("antigravity", {}), current_time()
        if at_once or is_due(mine, now):
            mine["triedAt"] = now
            turn.append(True)

    if program:
        update_saved(home, take_turn)
    if not turn:
        return
    done = subprocess.run(
        [program, "-p", "/usage", "--output-format", "json"],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=ANTIGRAVITY_SECONDS,
        cwd=tempfile.gettempdir(),
        check=True,
    )
    at = current_time()
    groups = [
        antigravity_group(group, at)
        for group in json.loads(done.stdout)["command"]["data"]["groups"]
    ]
    if any(group["windows"] for group in groups):
        update_saved(
            home,
            lambda saved: keep_newer(
                saved["antigravity"], "answer", {"at": at, "groups": groups}
            ),
        )


def antigravity_group(group, at):
    lengths = {"5h": FIVE_HOURS, "weekly": WEEK}
    return {
        "name": str(group["name"]),
        "windows": [
            window(
                lengths[bucket["window"]],
                100 * (1 - bucket["remaining_fraction"]),
                bucket.get("reset_time"),
                at,
                at,
            )
            for bucket in group.get("buckets") or []
            if bucket.get("window") in lengths
        ],
    }


def antigravity_today(folder):
    sql = (
        "SELECT COALESCE(SUM(step_count), 0), COUNT(conversation_id)"
        " FROM conversation_summaries WHERE datetime(last_modified_time) >= ?"
    )
    midnight = datetime.fromtimestamp(local_midnight(), timezone.utc)
    return query(
        folder / "conversation_summaries.db",
        sql,
        midnight.strftime("%Y-%m-%d %H:%M:%S"),
    )


def antigravity_numbers(home, saved, now):
    folder = home / ANTIGRAVITY
    if not folder.is_dir():
        return None
    mine = saved.get("antigravity") or {}
    answer = mine.get("answer") or {"at": None, "groups": []}
    chosen = str(read_json(folder / "settings.json").get("model") or "")
    model, effort = re.fullmatch(r"(.*?)\s*(?:\(([^)]*)\))?", chosen).groups()
    steps, sessions = unless_broken(antigravity_today, folder, otherwise=(None, None))
    return {
        "at": answer["at"],
        "groups": [
            {
                "name": group["name"],
                "label": pool(group["name"]),
                "active": bool(model) and pool(model) == pool(group["name"]),
                "windows": shown(group["windows"], now)["windows"],
            }
            for group in answer["groups"]
        ],
        "model": model or None,
        "effort": effort,
        "stepsToday": steps,
        "sessionsToday": sessions,
        "due": bool(antigravity_program(home)) and is_due(mine, now),
    }


def ask_programs(home, codex, ask, at_once):
    with ThreadPoolExecutor(max_workers=8) as programs:
        if "antigravity" in ask:
            programs.submit(unless_broken, ask_antigravity, home, at_once)
        waiting = {
            account["real"]: programs.submit(unless_broken, ask_codex, account)
            for account in codex
            if "codex" in ask
        }
    return {folder: job.result() for folder, job in waiting.items() if job.result()}


def collect(home, ask=(), at_once=False, codex_terminal=None):
    codex = accounts(home, ".codex", "sessions")
    answers = ask_programs(home, codex, ask, at_once)
    now = current_time()
    claude = []

    def remember(saved):
        for folder, answer in answers.items():
            keep_newer(saved.setdefault("codex", {}), folder, answer)
        # Not before this turn: someone else may have seen a newer login by now
        claude.extend(claude_accounts(home))
        follow_logins(claude, saved)
        unless_broken(follow_statusline, home, claude, saved)

    saved = unless_broken(update_saved, home, remember, otherwise={})
    nothing = {**shown([], now), "usedAt": 0}

    def with_numbers(account, read, otherwise):
        who = {key: account[key] for key in ("name", "folder", "folders")}
        return {**who, **unless_broken(read, account, saved, now, otherwise=otherwise)}

    return {
        "claude": [
            with_numbers(account, claude_numbers, {**nothing, "extra": None})
            for account in claude or claude_accounts(home)
        ],
        "codex": [with_numbers(account, codex_numbers, nothing) for account in codex],
        "antigravity": unless_broken(antigravity_numbers, home, saved, now),
        "codexTerminal": codex_terminal
        and unless_broken(codex_account_of, codex_terminal, codex),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--ask",
        action="append",
        choices=("codex", "antigravity"),
        default=[],
        help="run this program for newer numbers, Antigravity's at most every 5 minutes",
    )
    parser.add_argument(
        "--now", action="store_true", help="don't wait for the 5 minutes"
    )
    parser.add_argument(
        "--codex-terminal",
        type=int,
        metavar="PID",
        help="also tell which account this running Codex uses",
    )
    options = parser.parse_args()
    limits = collect(Path.home(), options.ask, options.now, options.codex_terminal)
    print(json.dumps(limits, ensure_ascii=False))
