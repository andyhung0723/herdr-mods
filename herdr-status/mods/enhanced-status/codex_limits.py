#!/usr/bin/env python3
import glob
import json
import os
import signal
import subprocess
import threading

RPC_TIMEOUT_SEC = 3.0


def kill_process_group(proc):
    # The npm `codex` is a launcher: its child holds the pipes and outlives a plain kill
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):  # macOS: EPERM once only zombies are left
        pass


def get_codex_limits():
    try:
        proc = subprocess.Popen(
            ["codex", "app-server", "--stdio"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            start_new_session=True,
        )
        # Killing the server ends the read loop below, even if it never answers
        deadline = threading.Timer(RPC_TIMEOUT_SEC, kill_process_group, [proc])
        deadline.start()
    except OSError:
        return read_latest_rollout_limits()

    try:
        init_req = {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {"clientInfo": {"name": "herdr", "version": "1.0.0"}},
        }
        req = {
            "jsonrpc": "2.0",
            "id": 2,
            "method": "account/rateLimits/read",
            "params": {},
        }
        proc.stdin.write(json.dumps(init_req) + "\n" + json.dumps(req) + "\n")
        proc.stdin.flush()

        for line in proc.stdout:
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if msg.get("id") == 2 and "error" in msg:
                break
            if msg.get("id") == 2:
                res = msg.get("result") or {}
                rl = (res.get("rateLimits") or {}).get("primary") or {}
                return {
                    "usedPercent": rl.get("usedPercent", 0),
                    "resetsAt": rl.get("resetsAt"),
                    "windowDurationMins": rl.get("windowDurationMins", 10080),
                    "resetCredits": (res.get("rateLimitResetCredits") or {}).get("availableCount", 0),
                }
    except (OSError, ValueError):
        pass
    finally:
        deadline.cancel()
        kill_process_group(proc)
        proc.wait()

    return read_latest_rollout_limits()


def read_latest_rollout_limits():
    try:
        home = os.path.expanduser("~")
        files = glob.glob(f"{home}/.codex/sessions/**/rollout-*.jsonl", recursive=True)
        if files:
            latest = max(files, key=os.path.getmtime)
            with open(latest, "r", encoding="utf-8") as f:
                for line in reversed(f.readlines()[-200:]):
                    if "rate_limits" in line:
                        d = json.loads(line)
                        p = d.get("payload", {}).get("rate_limits", {}).get("primary", {})
                        if p:
                            return {
                                "usedPercent": int(p.get("used_percent", 0)),
                                "resetsAt": p.get("resets_at"),
                                "windowDurationMins": p.get("window_minutes", 10080),
                                "resetCredits": 0,
                            }
    except Exception:
        pass

    return None


if __name__ == "__main__":
    data = get_codex_limits()
    if data:
        print(json.dumps(data))
