#!/usr/bin/env python3
import hashlib
import json
import os
import subprocess
import time
import urllib.request

CACHE_DIR = os.path.join(os.environ.get("XDG_CACHE_HOME") or os.path.expanduser("~/.cache"), "herdr")
CACHE_PATH = os.path.join(CACHE_DIR, "claude-limits.json")
CACHE_TTL_SEC = 45


def write_private_cache(payload: dict) -> None:
    os.makedirs(CACHE_DIR, mode=0o700, exist_ok=True)
    tmp_path = f"{CACHE_PATH}.{os.getpid()}.tmp"
    fd = os.open(tmp_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(payload, f)
    os.replace(tmp_path, CACHE_PATH)


def keychain_services(config_dir: str) -> list[str]:
    suffix = hashlib.sha256(config_dir.encode("utf-8")).hexdigest()[:8]
    services = [f"Claude Code-credentials-{suffix}"]
    # Only the default folder logs in under the plain name. Trying it for any other
    # folder would return the default account's token.
    if config_dir == os.path.expanduser("~/.claude"):
        services.append("Claude Code-credentials")
    return services


def read_keychain(service: str) -> str | None:
    try:
        res = subprocess.run(
            ["security", "find-generic-password", "-s", service, "-w"],
            capture_output=True,
            text=True,
            timeout=2,
        )
        if res.returncode == 0 and res.stdout.strip():
            return (json.loads(res.stdout.strip()).get("claudeAiOauth") or {}).get("accessToken")
    except (OSError, subprocess.SubprocessError, ValueError):
        pass
    return None


def fetch_live_usage(token: str) -> dict | None:
    try:
        req = urllib.request.Request(
            "https://api.anthropic.com/api/oauth/usage",
            headers={
                "Authorization": f"Bearer {token}",
                "anthropic-beta": "oauth-2025-04-20",
                "User-Agent": "claude-code/2.1.319",
                "Accept": "application/json",
            },
        )
        with urllib.request.urlopen(req, timeout=4) as resp:
            if resp.status == 200:
                return json.loads(resp.read().decode("utf-8"))
    except Exception:
        pass
    return None


def fetch_live_usage_of(config_dir: str) -> dict | None:
    # An account can have two logins stored, one of them expired
    for service in keychain_services(config_dir):
        token = read_keychain(service)
        live = fetch_live_usage(token) if token else None
        if isinstance(live, dict) and ("five_hour" in live or "seven_day" in live):
            return live
    return None


def load_local_profiles() -> list[dict]:
    """One entry per config folder, the most recently used account first."""
    home = os.path.expanduser("~")
    candidates = [
        (f"{home}/.claude-work", f"{home}/.claude-work/.claude.json"),
        (f"{home}/.claude", f"{home}/.claude.json"),
        (f"{home}/.claude", f"{home}/.claude/.claude.json"),
    ]
    profiles: dict[str, dict] = {}

    for config_dir, path in candidates:
        try:
            with open(path, "r", encoding="utf-8") as f:
                parsed = json.load(f)
        except (OSError, ValueError):
            continue
        cached = parsed.get("cachedUsageUtilization") or {}
        account = parsed.get("oauthAccount") or {}
        if not cached.get("utilization") and not account:
            continue
        profile = {
            "configDir": config_dir,
            "oauthAccount": account,
            "utilization": cached.get("utilization"),
            "fetchedAtMs": cached.get("fetchedAtMs") or 0,
        }
        known = profiles.get(config_dir)
        if known is None or profile["fetchedAtMs"] > known["fetchedAtMs"]:
            profile["oauthAccount"] = account or (known or {}).get("oauthAccount") or {}
            profiles[config_dir] = profile

    return sorted(profiles.values(), key=lambda p: p["fetchedAtMs"], reverse=True)


def read_recent_cache(profile: dict, now_ms: int) -> dict | None:
    """The cached usage, if it is fresh and belongs to this profile's account."""
    try:
        with open(CACHE_PATH, "r", encoding="utf-8") as f:
            cached = json.load(f)
    except (OSError, ValueError):
        return None
    cached_at = cached.get("fetchedAtMs") or 0
    if (
        cached.get("configDir") == profile["configDir"]
        and cached.get("utilization")
        and now_ms - cached_at < CACHE_TTL_SEC * 1000
        and cached_at >= profile["fetchedAtMs"]
    ):
        return cached
    return None


def usage_of(profile: dict, utilization: dict, fetched_at_ms: int | None, source: str) -> dict:
    return {
        "oauthAccount": profile["oauthAccount"],
        "utilization": utilization,
        "fetchedAtMs": fetched_at_ms,
        "source": source,
    }


def fetch_profile_usage(profile: dict, now_ms: int) -> dict | None:
    # The cache keeps the panel's 20 s refresh from spamming the OAuth endpoint
    cached = read_recent_cache(profile, now_ms)
    if cached:
        return usage_of(profile, cached["utilization"], cached["fetchedAtMs"], "cache")

    live = fetch_live_usage_of(profile["configDir"])
    if live is None:
        return None
    try:
        write_private_cache({"configDir": profile["configDir"], "utilization": live, "fetchedAtMs": now_ms})
    except OSError:
        pass
    return usage_of(profile, live, now_ms, "live")


def get_claude_limits() -> dict | None:
    """Usage of the most recently used account; another account only if that one has none."""
    now_ms = int(time.time() * 1000)
    for profile in load_local_profiles():
        usage = fetch_profile_usage(profile, now_ms)
        if usage:
            return usage
        if profile["utilization"]:
            return usage_of(profile, profile["utilization"], profile["fetchedAtMs"] or None, "local")
    return None


if __name__ == "__main__":
    data = get_claude_limits()
    if data:
        print(json.dumps(data))
