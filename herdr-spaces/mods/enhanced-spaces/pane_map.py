#!/usr/bin/env python3
"""Read one tab's split tree from Herdr Core without exposing terminal data."""

from __future__ import annotations

import json
import math
import os
import select
import subprocess
import sys
import time
from typing import Any

TIMEOUT_SECONDS = 2.0
MAX_RESPONSE_BYTES = 2 * 1024 * 1024
MAX_TREE_NODES = 2048
MAX_TREE_DEPTH = 32


class PaneMapError(Exception):
    pass


def stop_connection(process: subprocess.Popen) -> None:
    try:
        if process.poll() is None:
            process.terminate()
        try:
            process.wait(timeout=0.15)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=0.25)
    finally:
        for stream in (process.stdin, process.stdout):
            if stream is not None:
                stream.close()


def read_document(machine: str | None = None) -> Any:
    params = {"name": "herdr-app"}
    if machine:
        params["on"] = machine
    request = {"jsonrpc": "2.0", "id": 1, "method": "doc.get", "params": params}
    process = subprocess.Popen(
        ["hc", "connect"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )
    deadline = time.monotonic() + TIMEOUT_SECONDS
    response = bytearray()
    try:
        process.stdin.write((json.dumps(request) + "\n").encode("utf-8"))
        process.stdin.flush()
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0 or not select.select([process.stdout], [], [], remaining)[0]:
                raise PaneMapError("Core layout request timed out")
            chunk = os.read(process.stdout.fileno(), min(65536, MAX_RESPONSE_BYTES + 1 - len(response)))
            if not chunk:
                raise PaneMapError("Core layout connection ended without a response")
            response.extend(chunk)
            if len(response) > MAX_RESPONSE_BYTES:
                raise PaneMapError("Core layout response is too large")
            newline = response.find(b"\n")
            if newline >= 0:
                response = response[:newline]
                break
        try:
            message = json.loads(response)
        except (ValueError, UnicodeError, RecursionError) as exc:
            raise PaneMapError("Core layout response is invalid") from exc
        if not isinstance(message, dict) or message.get("id") != 1 or "error" in message:
            raise PaneMapError("Core layout request failed")
        result = message.get("result")
        if not isinstance(result, dict) or "value" not in result:
            raise PaneMapError("Core layout response has no document")
        return result["value"]
    finally:
        stop_connection(process)


def tab_tree(document: Any, tab_id: str, machine: str | None = None) -> dict:
    prefix = f"{machine}/" if machine else ""
    local_tab = tab_id[len(prefix):] if prefix and tab_id.startswith(prefix) else tab_id
    if not local_tab or not isinstance(document, dict) or not isinstance(document.get("spaces"), list):
        raise PaneMapError("Core layout document is unsupported")
    matches = []
    for space in document["spaces"]:
        if not isinstance(space, dict) or not isinstance(space.get("tabs"), list):
            raise PaneMapError("Core layout document is unsupported")
        matches.extend(tab for tab in space["tabs"] if isinstance(tab, dict) and tab.get("id") == local_tab)
    if len(matches) != 1:
        raise PaneMapError("Requested tab is unavailable")
    root = matches[0].get("root")
    visited = 0
    pane_ids = set()

    def sanitize(node: Any, depth: int) -> dict:
        nonlocal visited
        visited += 1
        if visited > MAX_TREE_NODES or depth > MAX_TREE_DEPTH or not isinstance(node, dict):
            raise PaneMapError("Core split tree is unsupported")
        kind = node.get("type")
        size = node.get("size", {"weight": 1})
        if kind not in ("row", "column", "block") or node.get("hidden"):
            raise PaneMapError("Core split tree is unsupported")
        if not isinstance(size, dict) or set(size) != {"weight"}:
            raise PaneMapError("Core split sizing is unsupported")
        weight = size["weight"]
        try:
            valid_weight = not isinstance(weight, bool) and isinstance(weight, (int, float)) and math.isfinite(weight) and weight > 0
        except OverflowError:
            valid_weight = False
        if not valid_weight:
            raise PaneMapError("Core split weight is invalid")
        clean = {"type": kind, "weight": weight}
        if kind == "block":
            pane_id = node.get("id")
            if not isinstance(pane_id, str) or not pane_id or pane_id in pane_ids or node.get("children"):
                raise PaneMapError("Core pane identity is invalid")
            pane_ids.add(pane_id)
            clean["id"] = prefix + pane_id
        else:
            children = node.get("children")
            if not isinstance(children, list) or not children:
                raise PaneMapError("Core split children are invalid")
            clean["children"] = [sanitize(child, depth + 1) for child in children]
        return clean

    return sanitize(root, 0)


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if len(args) not in (1, 2) or any(not value for value in args):
        print("Usage: pane_map.py TAB_ID [MACHINE]", file=sys.stderr)
        return 1
    tab_id, machine = args[0], args[1] if len(args) == 2 else None
    try:
        result = tab_tree(read_document(machine), tab_id, machine)
        print(json.dumps(result, ensure_ascii=False, separators=(",", ":"), allow_nan=False))
    except (PaneMapError, OSError, ValueError, RecursionError, subprocess.SubprocessError):
        print("Pane layout is unavailable", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
