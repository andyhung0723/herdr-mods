import copy
import importlib.util
import io
import json
import subprocess
import sys
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location(
    "pane_map", Path(__file__).resolve().parents[1] / "mods/enhanced-spaces/pane_map.py"
)
pane_map = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(pane_map)


def leaf(pane_id, **extra):
    return {"type": "block", "id": pane_id, "content": {"terminal": "private-session"}, **extra}


def document(root=None):
    return {"spaces": [{"name": "private-project", "folder": "/private/work", "tabs": [
        {"id": "tab1", "name": "private-task", "root": root or leaf("p1")},
        {"id": "tab2", "root": leaf("unrelated")},
    ]}]}


class PaneMapTests(unittest.TestCase):
    def test_nested_tree_preserves_direction_and_weights_and_strips_private_fields(self):
        root = {"type": "row", "id": "root", "children": [
            leaf("p1", size={"weight": 3}),
            {"type": "column", "size": {"weight": 2}, "children": [
                leaf("p2", name="private-title"), leaf("p3", size={"weight": 0.5}),
            ]},
        ]}
        result = pane_map.tab_tree(document(root), "tab1")
        self.assertEqual(result, {"type": "row", "weight": 1, "children": [
            {"type": "block", "weight": 3, "id": "p1"},
            {"type": "column", "weight": 2, "children": [
                {"type": "block", "weight": 1, "id": "p2"},
                {"type": "block", "weight": 0.5, "id": "p3"},
            ]},
        ]})
        serialized = json.dumps(result)
        for forbidden in ("private", "terminal", "content", "folder", "unrelated", "name"):
            self.assertNotIn(forbidden, serialized)

    def test_remote_ids_are_qualified_once_and_only_requested_tab_is_selected(self):
        for tab_id in ("tab1", "devbox/tab1"):
            with self.subTest(tab_id=tab_id):
                self.assertEqual(pane_map.tab_tree(document(), tab_id, "devbox"), {
                    "type": "block", "weight": 1, "id": "devbox/p1",
                })
        self.assertEqual(pane_map.tab_tree(document(), "tab2")["id"], "unrelated")

    def test_unknown_layout_or_invalid_weights_are_rejected(self):
        invalid = [
            {"type": "stack", "children": [leaf("p1")]},
            {"type": "row", "children": []},
            leaf("p1", size={"px": 100}),
            leaf("p1", size={"weight": True}),
            leaf("p1", size={"weight": 0}),
            leaf("p1", size={"weight": -1}),
            leaf("p1", size={"weight": float("nan")}),
            leaf("p1", size={"weight": float("inf")}),
            leaf("p1", size={"weight": 10 ** 1000}),
            leaf("p1", hidden=True),
            leaf(""),
            {"type": "row", "children": [leaf("p1"), leaf("p1")]},
        ]
        for root in invalid:
            with self.subTest(root=root), self.assertRaises(pane_map.PaneMapError):
                pane_map.tab_tree(document(root), "tab1")
        with self.assertRaises(pane_map.PaneMapError):
            pane_map.tab_tree(document(), "missing")
        duplicate = document()
        duplicate["spaces"][0]["tabs"].append(copy.deepcopy(duplicate["spaces"][0]["tabs"][0]))
        with self.assertRaises(pane_map.PaneMapError):
            pane_map.tab_tree(duplicate, "tab1")

    def test_tree_depth_and_node_limits(self):
        root = leaf("p1")
        for _ in range(pane_map.MAX_TREE_DEPTH + 1):
            root = {"type": "row", "children": [root]}
        with self.assertRaises(pane_map.PaneMapError):
            pane_map.tab_tree(document(root), "tab1")
        with patch.object(pane_map, "MAX_TREE_NODES", 2), self.assertRaises(pane_map.PaneMapError):
            pane_map.tab_tree(document({"type": "row", "children": [leaf("p1"), leaf("p2")]}), "tab1")

    def spawn_fake_core(self, code):
        process = subprocess.Popen([sys.executable, "-c", code], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.addCleanup(lambda: pane_map.stop_connection(process))
        return process

    def test_reader_sends_readonly_doc_get_request_and_reaps_connection(self):
        response = json.dumps({"jsonrpc": "2.0", "id": 1, "result": {"value": document(), "version": 7}})
        process = self.spawn_fake_core(
            "import json,sys,time; request=json.loads(sys.stdin.readline()); "
            "assert request=={'jsonrpc':'2.0','id':1,'method':'doc.get','params':{'name':'herdr-app','on':'devbox'}}; "
            f"print({response!r},flush=True);time.sleep(10)"
        )
        with patch.object(pane_map.subprocess, "Popen", return_value=process) as popen:
            self.assertEqual(pane_map.read_document("devbox"), document())
        popen.assert_called_once_with(["hc", "connect"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.assertIsNotNone(process.returncode)
        self.assertTrue(process.stdin.closed)
        self.assertTrue(process.stdout.closed)

    def test_timeout_stops_and_reaps_connection(self):
        process = self.spawn_fake_core("import time;time.sleep(10)")
        with patch.object(pane_map.subprocess, "Popen", return_value=process), patch.object(pane_map, "TIMEOUT_SECONDS", 0.05):
            with self.assertRaisesRegex(pane_map.PaneMapError, "timed out"):
                pane_map.read_document()
        self.assertIsNotNone(process.returncode)

    def test_oversized_response_and_invalid_protocol_reap_connection(self):
        cases = [
            ("print('x'*300,flush=True)", "too large"),
            ("print('not-json',flush=True)", "invalid"),
            ("print('{\\\"id\\\":2}',flush=True)", "failed"),
            ("print('{\\\"id\\\":1,\\\"error\\\":{\\\"message\\\":\\\"private\\\"}}',flush=True)", "failed"),
            ("pass", "without a response"),
        ]
        for code, message in cases:
            with self.subTest(message=message):
                process = self.spawn_fake_core(code)
                with patch.object(pane_map.subprocess, "Popen", return_value=process), patch.object(pane_map, "MAX_RESPONSE_BYTES", 256):
                    with self.assertRaisesRegex(pane_map.PaneMapError, message):
                        pane_map.read_document()
                self.assertIsNotNone(process.returncode)

    def test_connection_is_killed_and_reaped_when_termination_times_out(self):
        from unittest.mock import Mock

        process = Mock()
        process.poll.return_value = None
        process.wait.side_effect = [subprocess.TimeoutExpired("hc connect", 0.15), -9]
        pane_map.stop_connection(process)
        process.terminate.assert_called_once()
        process.kill.assert_called_once()
        self.assertEqual(process.wait.call_count, 2)
        process.stdin.close.assert_called_once()
        process.stdout.close.assert_called_once()

    def test_cli_outputs_whitelisted_tree_or_generic_failure(self):
        with patch.object(pane_map, "read_document", return_value=document()), redirect_stdout(io.StringIO()) as output:
            self.assertEqual(pane_map.main(["tab1"]), 0)
        self.assertEqual(json.loads(output.getvalue()), {"type": "block", "weight": 1, "id": "p1"})
        with patch.object(pane_map, "read_document", side_effect=ValueError("private-data")), redirect_stdout(io.StringIO()) as output, redirect_stderr(io.StringIO()) as error:
            self.assertEqual(pane_map.main(["tab1"]), 1)
        self.assertEqual(output.getvalue(), "")
        self.assertEqual(error.getvalue(), "Pane layout is unavailable\n")


if __name__ == "__main__":
    unittest.main()
