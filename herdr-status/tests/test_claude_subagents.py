import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = (
    Path(__file__).resolve().parents[1] / "mods/enhanced-status/claude_subagents.py"
)


class Statusline(unittest.TestCase):
    def test_without_a_transcript_it_reads_the_private_statusline_of_this_user(self):
        with tempfile.TemporaryDirectory() as home:
            transcript = Path(home, "projects/x/a.jsonl")
            subagents = transcript.with_suffix("") / "subagents"
            subagents.mkdir(parents=True)
            transcript.touch()
            (subagents / "agent-1.meta.json").write_text(
                json.dumps(dict(toolUseId="t1", description="Look around"))
            )
            cache = Path(home, ".cache/team-monitor")
            cache.mkdir(parents=True)
            (cache / "claude-statusline-input.json").write_text(
                json.dumps(dict(transcript_path=str(transcript)))
            )
            done = subprocess.run(
                [sys.executable, "-B", str(SCRIPT)],
                env=dict(os.environ, HOME=home),
                capture_output=True,
                text=True,
                check=True,
            )
        self.assertEqual(json.loads(done.stdout)["total"], 1)


if __name__ == "__main__":
    unittest.main()
