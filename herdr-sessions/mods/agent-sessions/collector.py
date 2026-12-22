#!/usr/bin/env python3
"""Collect recent Claude Code, Codex, and Antigravity (agy) sessions."""

import argparse
import glob
import json
import os
import re
import sqlite3
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import unquote, urlparse


NOISE_PREFIXES = (
    "<command-name>",
    "<local-command-",
    "<system-reminder>",
    "<environment_context>",
    "<INSTRUCTIONS>",
    "# AGENTS.md",
    "[Non-interactive Read-Only Scheduled Task",
)


def norm_path(p: str) -> str:
    if not p:
        return ""
    p = os.path.expanduser(p.strip())
    if not p:
        return ""
    try:
        if os.path.exists(p):
            p = os.path.realpath(p)
        else:
            p = os.path.normpath(p)
    except OSError:
        p = os.path.normpath(p)
    return p.rstrip("/") or "/"


def is_broad_dir(p: str) -> bool:
    norm = norm_path(p)
    if not norm or norm == "/":
        return True
    home_norm = norm_path(str(Path.home()))
    if norm == home_norm:
        return True
    parts = [seg for seg in norm.split("/") if seg]
    return len(parts) <= 2


def match_cwd(session_cwd: str, target_cwd: str) -> bool:
    if not target_cwd:
        return True
    s = norm_path(session_cwd)
    t = norm_path(target_cwd)
    if not s:
        return False
    if s == t:
        return True
    # Avoid expanding subdirectories when target is a broad root like ~ or /
    if is_broad_dir(t):
        return False
    # Include sessions inside subdirectories of the active workspace,
    # but avoid pulling in broad parent folders (e.g., ~/Workspace).
    if s.startswith(t + "/"):
        return True
    return False


def encode_claude_cwd(path: str) -> str:
    return re.sub(r"[^A-Za-z0-9-]", "-", path)


def clean_title(text: str, max_len: int = 120) -> str:
    if not text:
        return ""
    s = re.sub(r"\s+", " ", str(text)).strip()
    if len(s) > max_len:
        return s[: max_len - 1].rstrip() + "…"
    return s


def is_noise_prompt(text: str) -> bool:
    s = (text or "").lstrip()
    if not s:
        return True
    return any(s.startswith(prefix) for prefix in NOISE_PREFIXES)


def parse_iso_ms(ts: str, fallback_ms: int = 0) -> int:
    if not ts:
        return fallback_ms
    raw = str(ts).strip()
    try:
        if raw.endswith("Z"):
            raw = raw[:-1] + "+00:00"
        dt = datetime.fromisoformat(raw)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(dt.timestamp() * 1000)
    except ValueError:
        return fallback_ms


def ms_to_iso(ms: int) -> str:
    try:
        return datetime.fromtimestamp(ms / 1000.0, tz=timezone.utc).isoformat().replace("+00:00", "Z")
    except (OSError, OverflowError, ValueError):
        return ""


def _scan_claude_lines(lines, state):
    for line in lines:
        if not line or not line.strip():
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(obj, dict):
            continue

        if obj.get("isSidechain") is True:
            state["is_sidechain"] = True
        rec_type = obj.get("type")
        if rec_type == "derived-from":
            state["is_derived"] = True
        if obj.get("sessionId") and not state["session_id"]:
            state["session_id"] = str(obj["sessionId"])
        if not state["cwd"] and obj.get("cwd"):
            state["cwd"] = str(obj["cwd"])
        if not state["branch"] and obj.get("gitBranch"):
            state["branch"] = str(obj["gitBranch"])

        if rec_type == "custom-title" and obj.get("customTitle"):
            state["custom_title"] = str(obj["customTitle"])
        elif rec_type == "summary" and obj.get("summary"):
            state["summary_title"] = str(obj["summary"])
        elif rec_type == "user" and not state["first_user"] and not obj.get("isMeta"):
            msg = obj.get("message")
            text = ""
            if isinstance(msg, dict):
                content = msg.get("content")
                if isinstance(content, str):
                    text = content
                elif isinstance(content, list):
                    for block in content:
                        if isinstance(block, dict) and block.get("type") == "text":
                            candidate = str(block.get("text") or "")
                            if not is_noise_prompt(candidate):
                                text = candidate
                                break
            if text and not is_noise_prompt(text):
                state["first_user"] = text


def profile_from_config_dir(config_dir: Path, default_name: str) -> tuple[str, str]:
    name = config_dir.name
    if name == default_name:
        return "", ""
    prefix = f"{default_name}-"
    profile = name[len(prefix):] if name.startswith(prefix) else name.lstrip(".")
    return profile, str(config_dir)


def discover_profile_dirs(default_name: str, subdir_name: str) -> list[tuple[Path, str, str]]:
    home_dir = Path.home()
    found: list[tuple[Path, str, str]] = []
    seen: set[str] = set()
    for candidate in sorted(home_dir.glob(f"{default_name}*")):
        if not candidate.is_dir():
            continue
        sub = candidate / subdir_name
        if not sub.is_dir():
            continue
        key = norm_path(str(sub))
        if key in seen:
            continue
        seen.add(key)
        profile, config_dir = profile_from_config_dir(candidate, default_name)
        found.append((sub, profile, config_dir))
    return found


def parse_claude_file(path: Path, profile: str = "", config_dir: str = "") -> dict | None:
    if path.stem.startswith("agent-"):
        return None
    try:
        st = path.stat()
    except OSError:
        return None

    mtime_ms = int(st.st_mtime * 1000)
    state = {
        "session_id": path.stem,
        "cwd": "",
        "branch": "",
        "custom_title": "",
        "summary_title": "",
        "first_user": "",
        "is_sidechain": False,
        "is_derived": False,
    }

    try:
        file_size = st.st_size
        with path.open("rb") as fh:
            # Read head (up to 64KB / 80 lines) for cwd, branch, and first user prompt
            head_chunk = fh.read(65536).decode("utf-8", errors="ignore")
            _scan_claude_lines(head_chunk.splitlines()[:80], state)
            if state["is_sidechain"] or state["is_derived"]:
                return None
            # Also read tail (last 16KB) for custom-title / summary written near end of session
            if file_size > 65536:
                fh.seek(max(0, file_size - 16384))
                tail_chunk = fh.read(16384).decode("utf-8", errors="ignore")
                _scan_claude_lines(tail_chunk.splitlines()[1:], state)
    except OSError:
        return None

    if state["is_sidechain"] or state["is_derived"]:
        return None

    title = clean_title(state["custom_title"] or state["summary_title"] or state["first_user"])
    if not title:
        return None

    branch = state["branch"]
    cwd = state["cwd"]
    return {
        "id": state["session_id"],
        "provider": "claude",
        "profile": profile,
        "configDir": config_dir,
        "title": title,
        "cwd": norm_path(cwd) if cwd else "",
        "branch": branch if branch and branch != "HEAD" else "",
        "updatedMs": mtime_ms,
        "updatedAt": ms_to_iso(mtime_ms),
    }


def collect_claude(sources: list[tuple[Path, str, str]], target_cwd: str, scope: str, limit: int) -> list[dict]:
    candidate_files: list[tuple[float, Path, str, str]] = []
    target_norm = norm_path(target_cwd) if target_cwd else ""
    encoded_target = encode_claude_cwd(target_norm) if target_norm else ""
    allow_sub = not is_broad_dir(target_norm) if target_norm else True

    for base_dir, profile, config_dir in sources:
        if not base_dir.is_dir():
            continue
        try:
            proj_dirs = [p for p in base_dir.iterdir() if p.is_dir()]
        except OSError:
            continue

        if scope == "folder" and target_norm:
            scan_dirs = [
                d for d in proj_dirs
                if d.name == encoded_target or (allow_sub and d.name.startswith(encoded_target + "-"))
            ]
        else:
            scan_dirs = sorted(proj_dirs, key=lambda p: p.stat().st_mtime if p.exists() else 0, reverse=True)[:80]

        for d in scan_dirs:
            try:
                for f in d.glob("*.jsonl"):
                    try:
                        candidate_files.append((f.stat().st_mtime, f, profile, config_dir))
                    except OSError:
                        continue
            except OSError:
                continue

    candidate_files.sort(key=lambda item: item[0], reverse=True)
    max_scan = max(limit * 2, 32)

    results = []
    seen = set()
    for _, fpath, profile, config_dir in candidate_files[:max_scan]:
        rec = parse_claude_file(fpath, profile=profile, config_dir=config_dir)
        if not rec:
            continue
        dedupe_key = (rec["configDir"], rec["id"])
        if dedupe_key in seen:
            continue
        if scope == "folder" and target_norm:
            if rec["cwd"] and not match_cwd(rec["cwd"], target_norm):
                continue
        seen.add(dedupe_key)
        results.append(rec)
        if len(results) >= limit:
            break
    return results


def parse_codex_file(path: Path, profile: str = "", config_dir: str = "") -> dict | None:
    try:
        st = path.stat()
    except OSError:
        return None

    mtime_ms = int(st.st_mtime * 1000)
    session_id = ""
    cwd = ""
    branch = ""
    first_user = ""

    try:
        with path.open("r", encoding="utf-8", errors="ignore") as fh:
            for idx, line in enumerate(fh):
                if idx > 400:
                    break
                if not line.strip():
                    continue
                try:
                    obj = json.loads(line)
                except json.JSONDecodeError:
                    continue

                if not isinstance(obj, dict):
                    continue

                rec_type = obj.get("type")
                payload = obj.get("payload")
                if not isinstance(payload, dict):
                    continue

                if rec_type == "session_meta" and not session_id:
                    # Skip subagent and internal review threads
                    source = payload.get("source")
                    thread_source = str(payload.get("thread_source") or "")
                    if (
                        payload.get("parent_thread_id")
                        or (isinstance(source, dict) and "subagent" in source)
                        or thread_source in ("guardian_review", "subagent")
                    ):
                        return None
                    session_id = str(payload.get("id") or payload.get("session_id") or "")
                    cwd = str(payload.get("cwd") or "")
                    git_info = payload.get("git")
                    if isinstance(git_info, dict) and git_info.get("branch"):
                        branch = str(git_info["branch"])
                elif rec_type == "event_msg" and not first_user:
                    if payload.get("type") == "user_message":
                        msg = str(payload.get("message") or "")
                        if not is_noise_prompt(msg):
                            first_user = msg
                elif rec_type == "response_item" and not first_user:
                    if payload.get("role") == "user":
                        content = payload.get("content")
                        if isinstance(content, list):
                            for block in content:
                                if isinstance(block, dict):
                                    text = str(block.get("text") or "")
                                    if text and not is_noise_prompt(text):
                                        first_user = text
                                        break
                        elif isinstance(content, str) and not is_noise_prompt(content):
                            first_user = content

                if session_id and first_user:
                    break
    except OSError:
        return None

    title = clean_title(first_user)
    if not session_id or not title:
        return None

    return {
        "id": session_id,
        "provider": "codex",
        "profile": profile,
        "configDir": config_dir,
        "title": title,
        "cwd": norm_path(cwd) if cwd else "",
        "branch": branch if branch and branch != "HEAD" else "",
        "updatedMs": mtime_ms,
        "updatedAt": ms_to_iso(mtime_ms),
    }


def collect_codex(sources: list[tuple[Path, str, str]], target_cwd: str, scope: str, limit: int) -> list[dict]:
    files: list[tuple[float, Path, str, str]] = []
    for base_dir, profile, config_dir in sources:
        if not base_dir.is_dir():
            continue
        pattern = str(base_dir / "*" / "*" / "*" / "rollout-*.jsonl")
        for raw in glob.glob(pattern):
            p = Path(raw)
            try:
                files.append((p.stat().st_mtime, p, profile, config_dir))
            except OSError:
                continue

    files.sort(key=lambda item: item[0], reverse=True)
    target_norm = norm_path(target_cwd) if target_cwd else ""

    results = []
    seen = set()
    for _, fpath, profile, config_dir in files[:250]:
        rec = parse_codex_file(fpath, profile=profile, config_dir=config_dir)
        if not rec:
            continue
        dedupe_key = (rec["configDir"], rec["id"])
        if dedupe_key in seen:
            continue
        if scope == "folder" and target_norm and not match_cwd(rec["cwd"], target_norm):
            continue
        seen.add(dedupe_key)
        results.append(rec)
        if len(results) >= limit:
            break
    return results


def uri_to_path(uri: str) -> str:
    if not uri:
        return ""
    if uri.startswith("file://"):
        parsed = urlparse(uri)
        return norm_path(unquote(parsed.path))
    return norm_path(uri)


def collect_antigravity(db_path: Path, target_cwd: str, scope: str, limit: int) -> list[dict]:
    if not db_path.is_file():
        return []

    target_norm = norm_path(target_cwd) if target_cwd else ""
    results = []
    con = None
    try:
        con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True, timeout=1.5)
        cur = con.cursor()
        has_parents_table = bool(
            cur.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='conversation_parents'"
            ).fetchone()
        )
        parents_clause = (
            "AND NOT EXISTS (SELECT 1 FROM conversation_parents cp WHERE cp.conversation_id = conversation_summaries.conversation_id)"
            if has_parents_table
            else ""
        )
        rows = cur.execute(
            f"""
            SELECT conversation_id, title, preview, last_modified_time, workspace_uris
            FROM conversation_summaries
            WHERE nesting_depth = 0
              AND (parent_conversation_id = '' OR parent_conversation_id IS NULL)
              AND killed = 0
              {parents_clause}
            ORDER BY last_modified_time DESC
            LIMIT 250
            """
        ).fetchall()

        for conv_id, title_raw, preview_raw, mod_time, ws_uris_raw in rows:
            if not conv_id:
                continue
            workspaces = []
            if ws_uris_raw:
                try:
                    parsed = json.loads(ws_uris_raw)
                    if isinstance(parsed, list):
                        workspaces = [uri_to_path(u) for u in parsed if isinstance(u, str)]
                except json.JSONDecodeError:
                    pass

            matched_cwd = ""
            if scope == "folder" and target_norm:
                for ws in workspaces:
                    if match_cwd(ws, target_norm):
                        matched_cwd = ws
                        break
                if not matched_cwd:
                    continue
            else:
                matched_cwd = workspaces[0] if workspaces else ""

            title = clean_title(title_raw or preview_raw)
            if not title or is_noise_prompt(title):
                continue

            updated_ms = parse_iso_ms(mod_time)
            results.append({
                "id": str(conv_id),
                "provider": "antigravity",
                "profile": "",
                "configDir": "",
                "title": title,
                "cwd": matched_cwd,
                "branch": "",
                "updatedMs": updated_ms,
                "updatedAt": ms_to_iso(updated_ms) if updated_ms else str(mod_time or ""),
            })
            if len(results) >= limit:
                break
    except sqlite3.Error:
        return []
    finally:
        if con is not None:
            try:
                con.close()
            except sqlite3.Error:
                pass
    return results


def main() -> int:
    parser = argparse.ArgumentParser(description="Collect Claude/Codex/Antigravity sessions")
    parser.add_argument("--cwd", default="", help="Target workspace directory")
    parser.add_argument("--scope", choices=["folder", "all"], default="folder")
    parser.add_argument("--provider", choices=["all", "claude", "codex", "antigravity"], default="all")
    parser.add_argument("--limit", type=int, default=30)
    parser.add_argument("--claude-dir", action="append", default=None)
    parser.add_argument("--codex-dir", action="append", default=None)
    parser.add_argument(
        "--agy-db",
        default=str(Path.home() / ".gemini" / "antigravity-cli" / "conversation_summaries.db"),
    )
    args = parser.parse_args()

    limit = max(1, min(args.limit, 120))
    per_provider = max(1, min(limit, 30)) if args.provider == "all" else limit
    sessions = []

    if args.provider in ("all", "claude"):
        if args.claude_dir:
            claude_sources = [
                (Path(d), *profile_from_config_dir(Path(d).parent, ".claude"))
                for d in args.claude_dir
            ]
        else:
            claude_sources = discover_profile_dirs(".claude", "projects")
        sessions.extend(collect_claude(claude_sources, args.cwd, args.scope, per_provider))
    if args.provider in ("all", "codex"):
        if args.codex_dir:
            codex_sources = [
                (Path(d), *profile_from_config_dir(Path(d).parent, ".codex"))
                for d in args.codex_dir
            ]
        else:
            codex_sources = discover_profile_dirs(".codex", "sessions")
        sessions.extend(collect_codex(codex_sources, args.cwd, args.scope, per_provider))
    if args.provider in ("all", "antigravity"):
        sessions.extend(collect_antigravity(Path(args.agy_db), args.cwd, args.scope, per_provider))

    sessions.sort(key=lambda s: s.get("updatedMs", 0), reverse=True)
    if args.provider != "all":
        sessions = sessions[:limit]

    payload = {
        "cwd": norm_path(args.cwd) if args.cwd else "",
        "scope": args.scope,
        "provider": args.provider,
        "sessions": sessions,
    }
    sys.stdout.write(json.dumps(payload, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
