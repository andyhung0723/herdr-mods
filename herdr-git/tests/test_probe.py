import importlib.util
import json
import subprocess
import unittest
from pathlib import Path
from unittest import mock

PROBE = Path(__file__).resolve().parents[1] / "mods" / "enhanced-git" / "probe.py"
spec = importlib.util.spec_from_file_location("probe", PROBE)
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)


def gh_result(stdout="", stderr="", code=0):
    return subprocess.CompletedProcess(["gh"], code, stdout, stderr)


def review_threads(*, more_threads=False, more_comments=False):
    return json.dumps({"data": {"repository": {"pullRequest": {"reviewThreads": {
        "pageInfo": {"hasNextPage": more_threads},
        "nodes": [{
            "isResolved": False,
            "path": "src/a.js",
            "line": 3,
            "comments": {
                "pageInfo": {"hasNextPage": more_comments},
                "nodes": [{"body": "rename", "author": {"login": "alice"}}],
            },
        }],
    }}}}})


class ProbeFailureTest(unittest.TestCase):
    def run_with(self, result, action, *args):
        with mock.patch.object(probe.subprocess, "run", return_value=result):
            return action("gh", "acme/app", *args)

    def test_failed_diff_is_reported_as_failure(self):
        res = self.run_with(gh_result(stderr="HTTP 404", code=1), probe.action_pr_diff, "7")
        self.assertEqual((res["ok"], res["error"]), (False, "HTTP 404"))

    def test_failed_log_fetch_is_reported_as_failure(self):
        res = self.run_with(gh_result(stderr="run not found", code=1), probe.action_failed_log, "9")
        self.assertEqual((res["ok"], res["error"]), (False, "run not found"))

    def test_successful_diff_and_log_still_work(self):
        self.assertEqual(self.run_with(gh_result("+ a"), probe.action_pr_diff, "7")["diff"], "+ a")
        self.assertEqual(self.run_with(gh_result("boom"), probe.action_failed_log, "9")["log"], "boom")


class ReviewThreadPagingTest(unittest.TestCase):
    def comments(self, **paging):
        with mock.patch.object(probe.subprocess, "run", return_value=gh_result(review_threads(**paging))):
            return probe.action_pr_comments("gh", "acme/app", "7")

    def test_complete_list_is_not_marked_truncated(self):
        res = self.comments()
        self.assertEqual((res["ok"], res["truncated"], len(res["threads"])), (True, False, 1))

    def test_more_threads_or_replies_mark_the_list_truncated(self):
        self.assertTrue(self.comments(more_threads=True)["truncated"])
        self.assertTrue(self.comments(more_comments=True)["truncated"])


class BundleTest(unittest.TestCase):
    def test_numeric_owner_stays_a_string(self):
        with mock.patch.object(probe.subprocess, "run", return_value=gh_result("{}")) as run:
            probe.query_graphql("gh", "12345", "67890")
        argv = run.call_args.args[0]
        self.assertEqual(argv[argv.index("owner=12345") - 1], "-f")
        self.assertEqual(argv[argv.index("name=67890") - 1], "-f")

    def test_failed_queries_are_not_shown_as_an_empty_repository(self):
        with mock.patch.object(probe.subprocess, "run", return_value=gh_result(stderr="HTTP 401", code=1)):
            res = probe.action_bundle("gh", "acme/app", "main")
        self.assertTrue(res["hasRepo"])
        self.assertFalse(res["ok"])
        self.assertIn("HTTP 401", res["error"])

    def test_failed_runs_query_does_not_hide_pull_requests(self):
        def run(argv, **_):
            return gh_result(stderr="HTTP 403", code=1) if "run" in argv else gh_result('{"data": {"repository": {}}}')

        with mock.patch.object(probe.subprocess, "run", side_effect=run):
            res = probe.action_bundle("gh", "acme/app", "main")
        self.assertTrue(res["ok"])
        self.assertEqual(res["runs_error"], "HTTP 403")


if __name__ == "__main__":
    unittest.main()
