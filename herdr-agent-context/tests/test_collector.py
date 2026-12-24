import importlib.util
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

COLLECTOR = Path(__file__).resolve().parents[1] / "mods" / "enhanced-agent-context" / "collector.py"
spec = importlib.util.spec_from_file_location("collector", COLLECTOR)
collector = importlib.util.module_from_spec(spec)
spec.loader.exec_module(collector)

SECRET = "s3cr3tValue0123456789abcdefXYZ"


class ConnectorSecretsTest(unittest.TestCase):
    def shown(self, server):
        with tempfile.TemporaryDirectory() as home:
            (Path(home) / ".claude.json").write_text(json.dumps({"mcpServers": {"x": server}}))
            [connector] = collector.collect_connectors(Path(home), Path(home), "claude")
        return " ".join([connector["command"], *connector["args"]])

    def test_secrets_in_arguments_are_hidden(self):
        for args in (
            ["--api-key", SECRET],
            [f"--token={SECRET}"],
            ["-e", f"GITHUB_TOKEN={SECRET}"],
            ["--header", f"Authorization: Bearer {SECRET}"],
            [f"https://user:{SECRET}@host.example/sse"],
            [f"--url=https://host.example/sse?key={SECRET}"],
            [f"https://host.example/mcp/{SECRET}/sse"],
            ["--password", "short"],
        ):
            with self.subTest(args=args):
                shown = self.shown({"command": "npx", "args": args})
                self.assertNotIn(SECRET, shown)
                self.assertNotIn("short", shown)
                self.assertIn("•••", shown)

    def test_secret_in_the_server_url_is_hidden(self):
        self.assertEqual(self.shown({"url": f"https://host.example/mcp?key={SECRET}"}), "https://host.example/mcp?•••")

    def test_ordinary_arguments_stay_readable(self):
        args = ["-y", "@modelcontextprotocol/server-filesystem@2026.1.14", "/Users/dev/workspace", "--port", "3000", "chrome-devtools-mcp@latest"]
        self.assertEqual(self.shown({"command": "npx", "args": args}), " ".join(["npx", *args]))


class GitInfoTest(unittest.TestCase):
    def test_reading_a_folder_does_not_run_its_fsmonitor_program(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            monitor = root / "monitor.sh"
            monitor.write_text(f'#!/bin/sh\ntouch "{root}/ran"\n')
            monitor.chmod(0o755)
            subprocess.run(["git", "init", "-q", tmp], check=True)
            subprocess.run(["git", "-C", tmp, "config", "core.fsmonitor", str(monitor)], check=True)

            info = collector.collect_git_info(root)

            self.assertEqual((info["isRepo"], info["dirtyCount"]), (True, 1))
            self.assertFalse((root / "ran").exists())


if __name__ == "__main__":
    unittest.main()
