#!/usr/bin/env python3
"""Security-hardened Agent Scheduler & Inbox Runner for Herdr.

Invoked in two ways:
  1. macOS launchd StartInterval (every 60s): `scheduler.py --tick`
  2. On-demand from Herdr UI: `scheduler.py --run-task <task_id>` or `--status`
"""

from __future__ import annotations

import argparse
import datetime
import fcntl
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

MAX_INBOX_ITEMS = 100
MAX_OUTPUT_CHARS = 120_000
DEFAULT_TIMEOUT_SEC = 180
MAX_TIMEOUT_SEC = 600

BLOCKED_CWD_PREFIXES = (
    Path.home() / ".ssh",
    Path.home() / ".aws",
    Path.home() / ".gnupg",
    Path.home() / ".kube",
    Path.home() / "Library" / "Keychains",
    Path("/etc"),
    Path("/private/etc"),
    Path("/System"),
)

SECRET_PATTERNS = (
    (re.compile(r"\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}", re.IGNORECASE), r"\1[REDACTED]"),
    (re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b"), "[REDACTED_JWT]"),
    (re.compile(r"\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,})\b"), "[REDACTED_KEY]"),
    (re.compile(r"\b(gh[pousr]_[A-Za-z0-9]{20,})\b"), "[REDACTED_GH_TOKEN]"),
)

DEFAULT_CLI_PATHS = {
    "claude": [str(Path.home() / ".local" / "bin" / "claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude"],
    "codex": ["/opt/homebrew/bin/codex", str(Path.home() / ".local" / "bin" / "codex"), "/usr/local/bin/codex"],
    "agy": [str(Path.home() / ".local" / "bin" / "agy"), "/opt/homebrew/bin/agy", "/usr/local/bin/agy"],
}


def resolve_app_home(override: str | None = None) -> Path:
    if override:
        return Path(override).expanduser().resolve()
    env = os.environ.get("HERDR_APP_HOME")
    if env:
        return Path(env).expanduser().resolve()
    return (Path.home() / ".config" / "herdr-app").resolve()


def get_store_path(app_home: Path) -> Path:
    return app_home / "agent-schedule.json"


def get_inbox_path(app_home: Path) -> Path:
    return app_home / "agent-schedule-inbox.json"


def get_locks_dir(app_home: Path) -> Path:
    d = app_home / "data" / "schedule-locks"
    d.mkdir(parents=True, exist_ok=True)
    return d


def redact_secrets(text: str) -> str:
    out = str(text or "")
    for pat, repl in SECRET_PATTERNS:
        out = pat.sub(repl, out)
    if len(out) > MAX_OUTPUT_CHARS:
        out = out[:MAX_OUTPUT_CHARS] + "\n\n... [output truncated at 120KB]"
    return out


def atomic_write_json(path: Path, data: Any, mode: int = 0o600) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + f".tmp.{os.getpid()}")
    tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.chmod(tmp, mode)
    os.replace(tmp, path)


def load_json_safe(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return default


def resolve_cli_binary(agent: str) -> str:
    eng = str(agent or "claude").lower().strip()
    if eng not in DEFAULT_CLI_PATHS:
        raise ValueError(f"Unsupported agent: {eng}")
    found = shutil.which(eng)
    if found:
        return found
    for cand in DEFAULT_CLI_PATHS[eng]:
        if os.path.isfile(cand) and os.access(cand, os.X_OK):
            return cand
    raise FileNotFoundError(f"Cannot locate '{eng}' CLI binary in PATH or standard locations")


def validate_cwd(raw_cwd: str | None) -> Path:
    if not raw_cwd or not str(raw_cwd).strip():
        return Path.home()
    p = Path(str(raw_cwd).strip()).expanduser().resolve()
    for blocked in BLOCKED_CWD_PREFIXES:
        try:
            b = blocked.expanduser().resolve()
        except Exception:
            b = blocked
        if p == b or b in p.parents:
            raise ValueError(f"Blocked working directory: {blocked}")
    if not p.exists() or not p.is_dir():
        raise ValueError(f"Working directory does not exist: {p}")
    return p


def build_agent_argv(
    agent: str,
    prompt: str,
    mode: str,
    binary: str | None = None,
    timeout_sec: int = DEFAULT_TIMEOUT_SEC,
) -> list[str]:
    eng = str(agent or "claude").lower().strip()
    bin_path = binary or resolve_cli_binary(eng)
    safe = str(mode or "safe").lower().strip() != "standard"
    effective_prompt = (
        "[Non-interactive Read-Only Scheduled Task: Do NOT ask for confirmation, do NOT create a plan-only response, "
        "and do NOT modify or write any project files. Execute the search/analysis directly and output the final report.]\n\n"
        + prompt
        if safe
        else prompt
    )

    if eng == "claude":
        argv = [bin_path, "-p", effective_prompt]
        if safe:
            argv.extend(["--permission-mode", "dontAsk", "--disallowedTools", "Edit", "Write", "NotebookEdit"])
        return argv
    if eng == "codex":
        argv = [bin_path, "exec"]
        if safe:
            argv.extend(["--sandbox", "read-only"])
        argv.append(effective_prompt)
        return argv
    if eng == "agy":
        argv = [bin_path, "-p", effective_prompt, "--print-timeout", f"{int(timeout_sec)}s"]
        if safe:
            argv.append("--sandbox")
        return argv
    raise ValueError(f"Unsupported agent: {eng}")


def parse_hhmm(time_str: str) -> tuple[int, int]:
    m = re.match(r"^\s*(\d{1,2}):(\d{2})\s*$", str(time_str or "09:00"))
    if not m:
        return 9, 0
    return max(0, min(23, int(m.group(1)))), max(0, min(59, int(m.group(2))))


def is_task_due(task: dict[str, Any], now: datetime.datetime) -> bool:
    """Return True if an enabled task should run at `now` (called every ~60s)."""
    if not task.get("enabled", True):
        return False
    cadence = str(task.get("cadence") or "manual").lower().strip()
    if cadence == "manual":
        return False

    last_run_ms = task.get("lastRunAt")
    last_dt = (
        datetime.datetime.fromtimestamp(last_run_ms / 1000.0, tz=now.tzinfo)
        if isinstance(last_run_ms, (int, float)) and last_run_ms > 0
        else None
    )

    # Prevent running more than once within the same minute
    if last_dt is not None and (now - last_dt).total_seconds() < 55:
        return False

    if cadence == "interval":
        mins = max(5, min(1440, int(task.get("intervalMinutes") or 60)))
        if last_dt is None:
            return True
        return (now - last_dt).total_seconds() >= mins * 60 - 5

    hour, minute = parse_hhmm(str(task.get("time") or "09:00"))

    if cadence == "hourly":
        if now.minute != minute:
            return False
        if last_dt is not None and last_dt.hour == now.hour and last_dt.date() == now.date():
            return False
        return True

    if cadence == "daily":
        if now.hour != hour or now.minute != minute:
            return False
        if last_dt is not None and last_dt.date() == now.date():
            return False
        return True

    if cadence == "weekdays":
        if now.weekday() >= 5:  # Sat=5, Sun=6
            return False
        if now.hour != hour or now.minute != minute:
            return False
        if last_dt is not None and last_dt.date() == now.date():
            return False
        return True

    if cadence == "weekly":
        target_day = int(task.get("dayOfWeek") if task.get("dayOfWeek") is not None else 0) % 7
        if now.weekday() != target_day:
            return False
        if now.hour != hour or now.minute != minute:
            return False
        if last_dt is not None and last_dt.date() == now.date():
            return False
        return True

    return False


def send_macos_notification(title: str, subtitle: str, body: str) -> None:
    if sys.platform != "darwin":
        return
    try:
        script = (
            "on run argv\n"
            "  display notification (item 3 of argv) with title (item 1 of argv) subtitle (item 2 of argv)\n"
            "end run"
        )
        subprocess.run(
            ["/usr/bin/osascript", "-e", script, title[:80], subtitle[:80], body[:180]],
            capture_output=True,
            timeout=5,
            check=False,
        )
    except Exception:
        pass


def append_inbox_entry(app_home: Path, entry: dict[str, Any]) -> None:
    inbox_path = get_inbox_path(app_home)
    data = load_json_safe(inbox_path, {"version": 1, "runs": []})
    runs = data.get("runs") if isinstance(data, dict) and isinstance(data.get("runs"), list) else []
    runs.insert(0, entry)
    data = {"version": 1, "runs": runs[:MAX_INBOX_ITEMS], "updatedAt": int(time.time() * 1000)}
    atomic_write_json(inbox_path, data, mode=0o600)


def update_task_last_run(app_home: Path, task_id: str, ok: bool, finished_ms: int, summary: str) -> None:
    store_path = get_store_path(app_home)
    data = load_json_safe(store_path, None)
    if not isinstance(data, dict) or not isinstance(data.get("tasks"), list):
        return
    changed = False
    for t in data["tasks"]:
        if t.get("id") == task_id:
            t["lastRunAt"] = finished_ms
            t["lastStatus"] = "ok" if ok else "error"
            t["lastSummary"] = summary[:200]
            changed = True
            break
    if changed:
        atomic_write_json(store_path, data, mode=0o600)


def execute_task(app_home: Path, task: dict[str, Any], *, notify_os: bool = True, dry_run: bool = False) -> dict[str, Any]:
    task_id = str(task.get("id") or "unknown")
    task_name = str(task.get("name") or "Scheduled Task")
    agent = str(task.get("agent") or "claude").lower().strip()
    mode = str(task.get("mode") or "safe").lower().strip()
    prompt = str(task.get("prompt") or "").strip()
    timeout_sec = max(10, min(MAX_TIMEOUT_SEC, int(task.get("timeoutSec") or DEFAULT_TIMEOUT_SEC)))

    if not prompt:
        return {"ok": False, "error": "Task prompt is empty"}

    lock_path = get_locks_dir(app_home) / f"{re.sub(r'[^a-zA-Z0-9_-]', '_', task_id)}.lock"
    lock_fd = open(lock_path, "w")
    try:
        fcntl.flock(lock_fd.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        lock_fd.close()
        return {"ok": False, "skipped": True, "error": f"Task '{task_name}' is already running"}

    started = time.perf_counter()
    started_ms = int(time.time() * 1000)
    try:
        cwd = validate_cwd(task.get("cwd"))
        argv = build_agent_argv(agent, prompt, mode, timeout_sec=timeout_sec)
        if dry_run:
            return {"ok": True, "dryRun": True, "argv": argv, "cwd": str(cwd)}

        env = os.environ.copy()
        extra_paths = [str(Path.home() / ".local" / "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]
        env["PATH"] = ":".join(extra_paths + [env.get("PATH", "")])

        res = subprocess.run(
            argv,
            cwd=str(cwd),
            env=env,
            capture_output=True,
            text=True,
            timeout=timeout_sec,
            check=False,
        )
        elapsed_ms = round((time.perf_counter() - started) * 1000)
        finished_ms = int(time.time() * 1000)
        ok = res.returncode == 0
        raw_output = res.stdout.strip() if res.stdout.strip() else res.stderr.strip()
        if not ok and res.stderr.strip() and res.stdout.strip():
            raw_output = f"{res.stdout.strip()}\n\n--- STDERR ---\n{res.stderr.strip()}"
        cleaned = redact_secrets(raw_output or ("(no output)" if ok else f"Exit code {res.returncode}"))
        first_line = next((ln.strip() for ln in cleaned.splitlines() if ln.strip()), "")[:140]

        entry = {
            "id": f"run_{finished_ms}_{os.getpid()}",
            "taskId": task_id,
            "taskName": task_name,
            "agent": agent,
            "mode": mode,
            "cwd": str(cwd),
            "ok": ok,
            "exitCode": res.returncode,
            "startedAt": started_ms,
            "finishedAt": finished_ms,
            "elapsedMs": elapsed_ms,
            "summary": first_line or ("Completed" if ok else "Failed"),
            "output": cleaned,
            "unread": True,
        }
        append_inbox_entry(app_home, entry)
        update_task_last_run(app_home, task_id, ok, finished_ms, entry["summary"])

        if notify_os:
            status_label = "Completed" if ok else "Failed"
            send_macos_notification(f"Herdr Scheduler · {status_label}", f"{task_name} ({agent})", entry["summary"])

        return {"ok": ok, "run": entry}
    except subprocess.TimeoutExpired:
        elapsed_ms = round((time.perf_counter() - started) * 1000)
        finished_ms = int(time.time() * 1000)
        msg = f"Timed out after {timeout_sec}s"
        entry = {
            "id": f"run_{finished_ms}_{os.getpid()}",
            "taskId": task_id,
            "taskName": task_name,
            "agent": agent,
            "mode": mode,
            "cwd": str(task.get("cwd") or ""),
            "ok": False,
            "exitCode": -1,
            "startedAt": started_ms,
            "finishedAt": finished_ms,
            "elapsedMs": elapsed_ms,
            "summary": msg,
            "output": msg,
            "unread": True,
        }
        append_inbox_entry(app_home, entry)
        update_task_last_run(app_home, task_id, False, finished_ms, msg)
        if notify_os:
            send_macos_notification("Herdr Scheduler · Timeout", f"{task_name} ({agent})", msg)
        return {"ok": False, "error": msg, "run": entry}
    except Exception as exc:
        elapsed_ms = round((time.perf_counter() - started) * 1000)
        finished_ms = int(time.time() * 1000)
        msg = redact_secrets(str(exc))
        entry = {
            "id": f"run_{finished_ms}_{os.getpid()}",
            "taskId": task_id,
            "taskName": task_name,
            "agent": agent,
            "mode": mode,
            "cwd": str(task.get("cwd") or ""),
            "ok": False,
            "exitCode": -1,
            "startedAt": started_ms,
            "finishedAt": finished_ms,
            "elapsedMs": elapsed_ms,
            "summary": msg[:140],
            "output": msg,
            "unread": True,
        }
        append_inbox_entry(app_home, entry)
        update_task_last_run(app_home, task_id, False, finished_ms, msg[:140])
        return {"ok": False, "error": msg, "run": entry}
    finally:
        try:
            fcntl.flock(lock_fd.fileno(), fcntl.LOCK_UN)
        except Exception:
            pass
        lock_fd.close()


def cmd_tick(app_home: Path, now_override: datetime.datetime | None = None) -> dict[str, Any]:
    store = load_json_safe(get_store_path(app_home), {"tasks": []})
    tasks = store.get("tasks") if isinstance(store, dict) and isinstance(store.get("tasks"), list) else []
    now = now_override or datetime.datetime.now().astimezone()
    ran: list[str] = []
    for task in tasks:
        if is_task_due(task, now):
            res = execute_task(app_home, task, notify_os=True)
            if not res.get("skipped"):
                ran.append(str(task.get("id")))
    return {"ok": True, "checked": len(tasks), "ran": ran}


def cmd_status(app_home: Path) -> dict[str, Any]:
    agents_status = {}
    for eng in ("claude", "codex", "agy"):
        try:
            agents_status[eng] = resolve_cli_binary(eng)
        except Exception:
            agents_status[eng] = None
    daemon_loaded = False
    if sys.platform == "darwin":
        res = subprocess.run(
            ["/bin/launchctl", "print", f"gui/{os.getuid()}/com.herdr.agent-scheduler"],
            capture_output=True,
            check=False,
        )
        daemon_loaded = res.returncode == 0
    return {"ok": True, "daemonLoaded": daemon_loaded, "agents": agents_status}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Herdr Agent Scheduler Runner")
    parser.add_argument("--home", help="Override Herdr app home")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--tick", action="store_true", help="Check all enabled tasks and run those that are due")
    group.add_argument("--run-task", help="Execute a specific task by ID immediately")
    group.add_argument("--status", action="store_true", help="Check launchd daemon and installed agent CLIs")
    parser.add_argument("--dry-run", action="store_true", help="Print resolved argv without executing")
    args = parser.parse_args(argv)

    app_home = resolve_app_home(args.home)
    if args.status:
        print(json.dumps(cmd_status(app_home), ensure_ascii=False))
        return 0
    if args.tick:
        print(json.dumps(cmd_tick(app_home), ensure_ascii=False))
        return 0
    if args.run_task:
        store = load_json_safe(get_store_path(app_home), {"tasks": []})
        tasks = store.get("tasks") if isinstance(store, dict) else []
        target = next((t for t in tasks if t.get("id") == args.run_task), None)
        if not target:
            print(json.dumps({"ok": False, "error": f"Task not found: {args.run_task}"}))
            return 0
        res = execute_task(app_home, target, notify_os=not args.dry_run, dry_run=args.dry_run)
        print(json.dumps(res, ensure_ascii=False))
        return 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
