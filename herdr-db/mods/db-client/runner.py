#!/usr/bin/env python3
"""Security-hardened Database Workbench runner for Herdr (SQLite, PostgreSQL, MySQL/MariaDB)."""

from __future__ import annotations

import argparse
import base64
import datetime
import decimal
import json
import os
import re
import sqlite3
import subprocess
import sys
import time
import urllib.parse
from pathlib import Path
from typing import Any

KEYCHAIN_SERVICE = "herdr-db-client"
CONN_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")
MAX_LIMIT = 500
DEFAULT_LIMIT = 200
MAX_CELL_CHARS = 4000
MAX_RESPONSE_BYTES = 2 * 1024 * 1024  # 2 MiB
DEFAULT_TIMEOUT_SEC = 10.0
MAX_TIMEOUT_SEC = 30.0

BLOCKED_PATH_PREFIXES = (
    Path.home() / ".ssh",
    Path.home() / ".aws",
    Path.home() / ".gnupg",
    Path.home() / ".kube",
    Path.home() / ".config" / "gcloud",
    Path.home() / "Library" / "Keychains",
    Path("/etc"),
    Path("/private/etc"),
    Path("/System"),
    Path("/Library/Keychains"),
)

DESTRUCTIVE_KEYWORDS_RE = re.compile(
    r"\b(DROP|TRUNCATE|ALTER|GRANT|REVOKE|ATTACH|DETACH)\b",
    re.IGNORECASE,
)
WRITE_KEYWORDS_RE = re.compile(
    r"\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|TRUNCATE|ALTER|GRANT|REVOKE|MERGE|COPY|VACUUM|ATTACH|DETACH)\b",
    re.IGNORECASE,
)


def strip_sql_comments_and_strings(sql: str) -> str:
    """Remove SQL comments and quoted string literals for safe keyword inspection."""
    out: list[str] = []
    i = 0
    n = len(sql)
    while i < n:
        ch = sql[i]
        nxt = sql[i + 1] if i + 1 < n else ""
        # Line comment --
        if ch == "-" and nxt == "-":
            i += 2
            while i < n and sql[i] != "\n":
                i += 1
            out.append(" ")
            continue
        # Hash comment # (MySQL)
        if ch == "#":
            i += 1
            while i < n and sql[i] != "\n":
                i += 1
            out.append(" ")
            continue
        # Block comment /* ... */
        if ch == "/" and nxt == "*":
            i += 2
            while i + 1 < n and not (sql[i] == "*" and sql[i + 1] == "/"):
                i += 1
            i += 2
            out.append(" ")
            continue
        # Single-quoted string literal
        if ch == "'":
            i += 1
            while i < n:
                if sql[i] == "'" and i + 1 < n and sql[i + 1] == "'":
                    i += 2
                elif sql[i] == "\\" and i + 1 < n:
                    i += 2
                elif sql[i] == "'":
                    i += 1
                    break
                else:
                    i += 1
            out.append(" '' ")
            continue
        # Double-quoted identifier/string
        if ch == '"':
            i += 1
            while i < n:
                if sql[i] == '"' and i + 1 < n and sql[i + 1] == '"':
                    i += 2
                elif sql[i] == '"':
                    i += 1
                    break
                else:
                    i += 1
            out.append(' "" ')
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def split_statements(cleaned_sql: str) -> list[str]:
    return [stmt.strip() for stmt in cleaned_sql.split(";") if stmt.strip()]


def inspect_sql(sql: str) -> dict[str, Any]:
    """Analyze SQL for write operations and destructive patterns."""
    cleaned = strip_sql_comments_and_strings(sql or "")
    stmts = split_statements(cleaned)
    destructive_reasons: list[str] = []
    is_write = False

    for stmt in stmts:
        if WRITE_KEYWORDS_RE.search(stmt):
            is_write = True
        m = DESTRUCTIVE_KEYWORDS_RE.search(stmt)
        if m:
            kw = m.group(1).upper()
            reason = f"Contains destructive statement: {kw}"
            if reason not in destructive_reasons:
                destructive_reasons.append(reason)
        if re.match(r"^\s*DELETE\b", stmt, re.IGNORECASE) and not re.search(r"\bWHERE\b", stmt, re.IGNORECASE):
            reason = "DELETE without WHERE clause"
            if reason not in destructive_reasons:
                destructive_reasons.append(reason)
        if re.match(r"^\s*UPDATE\b", stmt, re.IGNORECASE) and not re.search(r"\bWHERE\b", stmt, re.IGNORECASE):
            reason = "UPDATE without WHERE clause"
            if reason not in destructive_reasons:
                destructive_reasons.append(reason)

    return {
        "isWrite": is_write,
        "isDestructive": len(destructive_reasons) > 0,
        "reasons": destructive_reasons,
        "statementCount": len(stmts),
    }


def validate_conn_id(conn_id: str) -> str:
    cid = str(conn_id or "").strip()
    if not CONN_ID_RE.match(cid):
        raise ValueError("Invalid connection ID")
    return cid


def keychain_set(conn_id: str, password: str) -> dict[str, Any]:
    cid = validate_conn_id(conn_id)
    if not isinstance(password, str) or password == "":
        return keychain_delete(cid)
    res = subprocess.run(
        [
            "/usr/bin/security",
            "add-generic-password",
            "-U",
            "-s",
            KEYCHAIN_SERVICE,
            "-a",
            cid,
            "-w",
            password,
        ],
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )
    if res.returncode != 0:
        return {"ok": False, "error": res.stderr.strip() or "Failed to store password in macOS Keychain"}
    return {"ok": True, "hasPassword": True}


def keychain_delete(conn_id: str) -> dict[str, Any]:
    cid = validate_conn_id(conn_id)
    subprocess.run(
        [
            "/usr/bin/security",
            "delete-generic-password",
            "-s",
            KEYCHAIN_SERVICE,
            "-a",
            cid,
        ],
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )
    return {"ok": True, "hasPassword": False}


def keychain_get(conn_id: str) -> str:
    cid = validate_conn_id(conn_id)
    res = subprocess.run(
        [
            "/usr/bin/security",
            "find-generic-password",
            "-s",
            KEYCHAIN_SERVICE,
            "-a",
            cid,
            "-w",
        ],
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )
    if res.returncode != 0:
        return ""
    return res.stdout.rstrip("\r\n")


def keychain_has(conn_id: str) -> dict[str, Any]:
    cid = validate_conn_id(conn_id)
    res = subprocess.run(
        [
            "/usr/bin/security",
            "find-generic-password",
            "-s",
            KEYCHAIN_SERVICE,
            "-a",
            cid,
        ],
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )
    return {"ok": True, "hasPassword": res.returncode == 0}


def validate_sqlite_path(raw_path: str, read_only: bool) -> Path:
    if not raw_path or not isinstance(raw_path, str):
        raise ValueError("SQLite database path is required")
    stripped = raw_path.strip()
    if stripped == ":memory:":
        raise ValueError("In-memory ':memory:' databases are not persistent; specify a file path")
    if "\x00" in stripped:
        raise ValueError("Invalid null byte in file path")

    resolved = Path(stripped).expanduser().resolve()
    for blocked in BLOCKED_PATH_PREFIXES:
        try:
            blocked_res = blocked.expanduser().resolve()
        except Exception:
            blocked_res = blocked
        if resolved == blocked_res or blocked_res in resolved.parents:
            raise ValueError(f"Blocked access to sensitive system directory: {blocked}")

    if read_only and not resolved.exists():
        raise ValueError(f"SQLite file does not exist: {resolved}")
    if resolved.exists() and resolved.is_dir():
        raise ValueError(f"Path is a directory, not a SQLite file: {resolved}")
    return resolved


def serialize_cell(val: Any) -> Any:
    if val is None:
        return None
    if isinstance(val, (bool, int, float)):
        return val
    if isinstance(val, decimal.Decimal):
        return str(val)
    if isinstance(val, (datetime.datetime, datetime.date, datetime.time)):
        return val.isoformat()
    if isinstance(val, (bytes, bytearray, memoryview)):
        raw = bytes(val)
        if len(raw) > 512:
            return f"<BLOB {len(raw)} bytes>"
        try:
            text = raw.decode("utf-8")
            if len(text) > MAX_CELL_CHARS:
                return text[:MAX_CELL_CHARS] + "… [truncated]"
            return text
        except UnicodeDecodeError:
            return f"<BLOB base64:{base64.b64encode(raw[:64]).decode('ascii')}... ({len(raw)} bytes)>"
    s = str(val)
    if len(s) > MAX_CELL_CHARS:
        return s[:MAX_CELL_CHARS] + "… [truncated]"
    return s


def clamp_limit(raw_limit: Any) -> int:
    try:
        v = int(raw_limit)
    except Exception:
        return DEFAULT_LIMIT
    return max(1, min(MAX_LIMIT, v))


def clamp_timeout(raw_timeout: Any) -> float:
    try:
        v = float(raw_timeout)
    except Exception:
        return DEFAULT_TIMEOUT_SEC
    return max(1.0, min(MAX_TIMEOUT_SEC, v))


def quote_ident(name: str, engine: str) -> str:
    if not name or "\x00" in name:
        raise ValueError("Invalid identifier")
    if engine == "mysql":
        return "`" + name.replace("`", "``") + "`"
    return '"' + name.replace('"', '""') + '"'


def connect_sqlite(conn_cfg: dict[str, Any], read_only: bool, timeout: float) -> sqlite3.Connection:
    db_path = validate_sqlite_path(str(conn_cfg.get("filePath") or conn_cfg.get("database") or ""), read_only)
    encoded = urllib.parse.quote(str(db_path), safe="/:")
    mode = "ro" if read_only else "rwc"
    uri = f"file:{encoded}?mode={mode}"
    db = sqlite3.connect(uri, uri=True, timeout=timeout)
    if read_only:
        db.execute("PRAGMA query_only = ON")
    return db


def connect_postgres(conn_cfg: dict[str, Any], read_only: bool, timeout: float):
    try:
        import psycopg  # type: ignore
    except ImportError as exc:
        raise RuntimeError(
            "PostgreSQL driver (psycopg) is not installed. Run `python3 herdr-db/install.py` to provision ~/.config/herdr-app/data/db-venv."
        ) from exc

    conn_id = str(conn_cfg.get("id") or "")
    password = keychain_get(conn_id) if conn_id else ""
    host = str(conn_cfg.get("host") or "127.0.0.1").strip()
    port = int(conn_cfg.get("port") or 5432)
    dbname = str(conn_cfg.get("database") or "postgres").strip()
    user = str(conn_cfg.get("user") or "").strip()
    sslmode = str(conn_cfg.get("sslMode") or "prefer").strip()

    kwargs: dict[str, Any] = {
        "host": host,
        "port": port,
        "dbname": dbname,
        "user": user,
        "connect_timeout": int(timeout),
        "sslmode": sslmode,
        "autocommit": True,
    }
    if password:
        kwargs["password"] = password

    db = psycopg.connect(**kwargs)
    with db.cursor() as cur:
        cur.execute(f"SET statement_timeout = {int(timeout * 1000)}")
        if read_only:
            cur.execute("SET default_transaction_read_only = on")
    return db


def connect_mysql(conn_cfg: dict[str, Any], read_only: bool, timeout: float):
    try:
        import pymysql  # type: ignore
    except ImportError as exc:
        raise RuntimeError(
            "MySQL driver (pymysql) is not installed. Run `python3 herdr-db/install.py` to provision ~/.config/herdr-app/data/db-venv."
        ) from exc

    conn_id = str(conn_cfg.get("id") or "")
    password = keychain_get(conn_id) if conn_id else ""
    host = str(conn_cfg.get("host") or "127.0.0.1").strip()
    port = int(conn_cfg.get("port") or 3306)
    database = str(conn_cfg.get("database") or "").strip()
    user = str(conn_cfg.get("user") or "root").strip()
    ssl_mode = str(conn_cfg.get("sslMode") or "prefer").strip().lower()

    kwargs: dict[str, Any] = {
        "host": host,
        "port": port,
        "user": user,
        "password": password,
        "database": database or None,
        "connect_timeout": timeout,
        "read_timeout": timeout,
        "write_timeout": timeout,
        "charset": "utf8mb4",
        "autocommit": True,
    }
    if ssl_mode in ("require", "verify-ca", "verify-full"):
        kwargs["ssl"] = {"ssl_mode": ssl_mode.upper()}

    db = pymysql.connect(**kwargs)
    with db.cursor() as cur:
        if read_only:
            cur.execute("SET SESSION TRANSACTION READ ONLY")
        try:
            cur.execute(f"SET SESSION MAX_EXECUTION_TIME = {int(timeout * 1000)}")
        except Exception:
            pass
    return db


def open_connection(conn_cfg: dict[str, Any], read_only: bool, timeout: float):
    engine = str(conn_cfg.get("engine") or "sqlite").lower().strip()
    if engine == "sqlite":
        return engine, connect_sqlite(conn_cfg, read_only, timeout)
    if engine == "postgres":
        return engine, connect_postgres(conn_cfg, read_only, timeout)
    if engine == "mysql":
        return engine, connect_mysql(conn_cfg, read_only, timeout)
    raise ValueError(f"Unsupported database engine: {engine}")


def action_test(payload: dict[str, Any]) -> dict[str, Any]:
    started = time.perf_counter()
    conn_cfg = payload.get("connection") or {}
    timeout = clamp_timeout(payload.get("timeoutSec"))
    engine, db = open_connection(conn_cfg, read_only=True, timeout=timeout)
    try:
        cur = db.cursor()
        if engine == "sqlite":
            cur.execute("SELECT sqlite_version()")
        elif engine == "postgres":
            cur.execute("SELECT version()")
        else:
            cur.execute("SELECT VERSION()")
        row = cur.fetchone()
        version = str(row[0]) if row else ""
        elapsed = round((time.perf_counter() - started) * 1000)
        return {"ok": True, "engine": engine, "version": version[:160], "elapsedMs": elapsed}
    finally:
        try:
            db.close()
        except Exception:
            pass


def action_tables(payload: dict[str, Any]) -> dict[str, Any]:
    conn_cfg = payload.get("connection") or {}
    timeout = clamp_timeout(payload.get("timeoutSec"))
    engine, db = open_connection(conn_cfg, read_only=True, timeout=timeout)
    try:
        cur = db.cursor()
        tables: list[dict[str, str]] = []
        if engine == "sqlite":
            cur.execute(
                "SELECT name, type FROM sqlite_master "
                "WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' "
                "ORDER BY type, name"
            )
            for name, kind in cur.fetchall():
                tables.append({"name": str(name), "schema": "main", "type": str(kind).lower()})
        elif engine == "postgres":
            cur.execute(
                "SELECT table_schema, table_name, table_type "
                "FROM information_schema.tables "
                "WHERE table_schema NOT IN ('pg_catalog', 'information_schema') "
                "ORDER BY table_schema, table_name LIMIT 500"
            )
            for sch, name, kind in cur.fetchall():
                t = "view" if "VIEW" in str(kind).upper() else "table"
                tables.append({"name": str(name), "schema": str(sch), "type": t})
        else:
            cur.execute(
                "SELECT table_schema, table_name, table_type "
                "FROM information_schema.tables "
                "WHERE table_schema = DATABASE() "
                "ORDER BY table_name LIMIT 500"
            )
            for sch, name, kind in cur.fetchall():
                t = "view" if "VIEW" in str(kind).upper() else "table"
                tables.append({"name": str(name), "schema": str(sch), "type": t})
        return {"ok": True, "tables": tables}
    finally:
        try:
            db.close()
        except Exception:
            pass


def action_schema(payload: dict[str, Any]) -> dict[str, Any]:
    conn_cfg = payload.get("connection") or {}
    table = str(payload.get("table") or "").strip()
    schema_name = str(payload.get("schema") or "").strip()
    if not table:
        raise ValueError("Table name is required")
    timeout = clamp_timeout(payload.get("timeoutSec"))
    engine, db = open_connection(conn_cfg, read_only=True, timeout=timeout)
    try:
        cur = db.cursor()
        columns: list[dict[str, Any]] = []
        foreign_keys: list[dict[str, str]] = []

        if engine == "sqlite":
            qtable = quote_ident(table, "sqlite")
            cur.execute(f"PRAGMA table_info({qtable})")
            for _cid, name, col_type, notnull, dflt, pk in cur.fetchall():
                columns.append(
                    {
                        "name": str(name),
                        "type": str(col_type or "ANY"),
                        "nullable": not bool(notnull),
                        "pk": bool(pk),
                        "defaultValue": None if dflt is None else str(dflt),
                    }
                )
            cur.execute(f"PRAGMA foreign_key_list({qtable})")
            for row in cur.fetchall():
                # (id, seq, table, from, to, on_update, on_delete, match)
                foreign_keys.append(
                    {
                        "column": str(row[3]),
                        "refTable": str(row[2]),
                        "refColumn": str(row[4]),
                    }
                )
        elif engine == "postgres":
            sch = schema_name or "public"
            cur.execute(
                "SELECT c.column_name, c.data_type, c.is_nullable, c.column_default, "
                "EXISTS (SELECT 1 FROM information_schema.table_constraints tc "
                "JOIN information_schema.key_column_usage kcu "
                "ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema "
                "WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = c.table_schema "
                "AND tc.table_name = c.table_name AND kcu.column_name = c.column_name) AS is_pk "
                "FROM information_schema.columns c "
                "WHERE c.table_schema = %s AND c.table_name = %s "
                "ORDER BY c.ordinal_position",
                (sch, table),
            )
            for name, dtype, nullable, dflt, is_pk in cur.fetchall():
                columns.append(
                    {
                        "name": str(name),
                        "type": str(dtype),
                        "nullable": str(nullable).upper() == "YES",
                        "pk": bool(is_pk),
                        "defaultValue": None if dflt is None else str(dflt),
                    }
                )
            cur.execute(
                "SELECT kcu.column_name, ccu.table_name AS ref_table, ccu.column_name AS ref_column "
                "FROM information_schema.table_constraints tc "
                "JOIN information_schema.key_column_usage kcu "
                "ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema "
                "JOIN information_schema.constraint_column_usage ccu "
                "ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema "
                "WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = %s AND tc.table_name = %s",
                (sch, table),
            )
            for col, ref_t, ref_c in cur.fetchall():
                foreign_keys.append({"column": str(col), "refTable": str(ref_t), "refColumn": str(ref_c)})
        else:
            cur.execute(
                "SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, COLUMN_KEY "
                "FROM information_schema.COLUMNS "
                "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = %s "
                "ORDER BY ORDINAL_POSITION",
                (table,),
            )
            for name, dtype, nullable, dflt, col_key in cur.fetchall():
                columns.append(
                    {
                        "name": str(name),
                        "type": str(dtype),
                        "nullable": str(nullable).upper() == "YES",
                        "pk": str(col_key).upper() == "PRI",
                        "defaultValue": None if dflt is None else str(dflt),
                    }
                )
            cur.execute(
                "SELECT COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME "
                "FROM information_schema.KEY_COLUMN_USAGE "
                "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = %s AND REFERENCED_TABLE_NAME IS NOT NULL",
                (table,),
            )
            for col, ref_t, ref_c in cur.fetchall():
                foreign_keys.append({"column": str(col), "refTable": str(ref_t), "refColumn": str(ref_c)})

        return {"ok": True, "table": table, "schema": schema_name, "columns": columns, "foreignKeys": foreign_keys}
    finally:
        try:
            db.close()
        except Exception:
            pass


def action_query(payload: dict[str, Any]) -> dict[str, Any]:
    started = time.perf_counter()
    conn_cfg = payload.get("connection") or {}
    sql = str(payload.get("sql") or "").strip()
    if not sql:
        return {"ok": False, "error": "SQL query is empty", "elapsedMs": 0}

    read_only = payload.get("readOnly", True) is not False
    confirm_destructive = payload.get("confirmDestructive", False) is True
    limit = clamp_limit(payload.get("limit"))
    timeout = clamp_timeout(payload.get("timeoutSec"))

    risk = inspect_sql(sql)
    if read_only and risk["isWrite"]:
        return {
            "ok": False,
            "readOnlyBlocked": True,
            "error": "Read-Only Safe Mode is ON. Switch to RW mode to run write statements.",
            "elapsedMs": 0,
        }
    if risk["isDestructive"] and not confirm_destructive:
        return {
            "ok": False,
            "requiresConfirm": True,
            "reasons": risk["reasons"],
            "error": "; ".join(risk["reasons"]),
            "elapsedMs": 0,
        }

    engine, db = open_connection(conn_cfg, read_only=read_only, timeout=timeout)
    try:
        cur = db.cursor()
        if engine == "sqlite":
            # Enforce query timeout via progress handler
            deadline = time.monotonic() + timeout

            def _check_timeout() -> int:
                return 1 if time.monotonic() > deadline else 0

            db.set_progress_handler(_check_timeout, 10000)

        cur.execute(sql)
        if not read_only and engine == "sqlite":
            db.commit()

        columns: list[str] = []
        rows: list[list[Any]] = []
        has_more = False
        truncated_bytes = False
        affected = cur.rowcount if cur.rowcount is not None and cur.rowcount >= 0 else 0

        if cur.description:
            columns = [str(desc[0]) for desc in cur.description]
            fetched = cur.fetchmany(limit + 1)
            if len(fetched) > limit:
                has_more = True
                fetched = fetched[:limit]

            approx_bytes = 0
            for raw_row in fetched:
                ser_row = [serialize_cell(v) for v in raw_row]
                row_size = len(json.dumps(ser_row, ensure_ascii=False).encode("utf-8"))
                if approx_bytes + row_size > MAX_RESPONSE_BYTES:
                    truncated_bytes = True
                    has_more = True
                    break
                approx_bytes += row_size
                rows.append(ser_row)

        elapsed = round((time.perf_counter() - started) * 1000)
        return {
            "ok": True,
            "columns": columns,
            "rows": rows,
            "rowCount": len(rows),
            "affectedRows": affected,
            "hasMore": has_more,
            "truncatedBytes": truncated_bytes,
            "limit": limit,
            "elapsedMs": elapsed,
        }
    finally:
        try:
            db.close()
        except Exception:
            pass


def dispatch(payload: dict[str, Any]) -> dict[str, Any]:
    action = str(payload.get("action") or "").strip()
    if action == "keychain.set":
        return keychain_set(str(payload.get("connId") or ""), str(payload.get("password") or ""))
    if action == "keychain.delete":
        return keychain_delete(str(payload.get("connId") or ""))
    if action == "keychain.has":
        return keychain_has(str(payload.get("connId") or ""))
    if action == "test":
        return action_test(payload)
    if action == "tables":
        return action_tables(payload)
    if action == "schema":
        return action_schema(payload)
    if action == "query":
        return action_query(payload)
    return {"ok": False, "error": f"Unknown action: {action}"}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Herdr Secure DB Workbench Runner")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--payload", help="JSON payload string (never use for passwords)")
    group.add_argument("--payload-file", help="Path to ephemeral 0600 JSON payload file (auto-deleted)")
    args = parser.parse_args(argv)

    payload_file: Path | None = Path(args.payload_file) if args.payload_file else None
    try:
        if payload_file is not None:
            raw = payload_file.read_text("utf-8")
        else:
            raw = args.payload or ""
        payload = json.loads(raw)
        if not isinstance(payload, dict):
            raise ValueError("Payload must be a JSON object")
    except Exception as exc:
        print(json.dumps({"ok": False, "error": f"Invalid payload: {exc}"}))
        return 0
    finally:
        if payload_file is not None:
            try:
                payload_file.unlink(missing_ok=True)
            except Exception:
                pass

    try:
        result = dispatch(payload)
    except Exception as exc:
        result = {"ok": False, "error": str(exc)}

    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
