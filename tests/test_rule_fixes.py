"""Regression tests for any-file checks, bundled check files, and installer placement."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"

ANY = {
    "type": "must_contain",
    "values": ["data-chat=\"disclosure\""],
    "number": None,
    "files": ["app/**/*.tsx", "components/**/*.tsx"],
    "pass_example": "<p data-chat=\"disclosure\">AI</p>",
    "fail_example": "<p>AI</p>",
    "look_in": "everything",
    "match": "any_file",
}


class AnyFileAndBundleTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp())
        self.project = self.tmp / "project"
        self.project.mkdir()
        kit = self.tmp / "kit"
        kit.mkdir()
        for name in ("check_rules.py", "install.py"):
            shutil.copyfile(WEB / name, kit / name)
        (kit / "AGENTS.md").write_text("# Test\n", encoding="utf-8")
        (kit / "settings.json").write_text(json.dumps({"hooks": {"PreToolUse": [], "Stop": []}}), encoding="utf-8")
        (kit / "rules.json").write_text(json.dumps({
            "rules": [{"id": "E1", "rule": "E1 [Must pass before finishing] Show the disclosure.", "enforced_by": "check", "check": ANY}],
            "bundled_files": [
                {"path": "scripts/chat/check-chat.py", "content": "print('chat check')\n"},
                {"path": "scripts/chat/chat-checks.json", "content": "[]\n"},
                {"path": "../escape.py", "content": "bad"},
                {"path": "/abs.py", "content": "bad"},
            ],
        }), encoding="utf-8")
        self.kit = kit

    def tearDown(self) -> None:
        shutil.rmtree(self.tmp)

    def check(self, *args: str, stdin: str | None = None) -> subprocess.CompletedProcess:
        return subprocess.run([sys.executable, str(self.project / ".claude" / "checks" / "check_rules.py"), *args], cwd=self.project, input=stdin, capture_output=True, text=True)

    def test_any_file_passes_when_one_file_matches_and_fails_when_none_do(self) -> None:
        installed = subprocess.run([sys.executable, str(self.kit / "install.py"), str(self.project)], capture_output=True, text=True)
        self.assertEqual(installed.returncode, 0, installed.stderr + installed.stdout)
        self.assertEqual((self.project / "scripts/chat/check-chat.py").read_text(), "print('chat check')\n")
        self.assertTrue((self.project / "scripts/chat/chat-checks.json").exists())
        self.assertFalse((self.tmp / "escape.py").exists())
        self.assertFalse((self.project / "abs.py").exists())

        (self.project / "app").mkdir()
        (self.project / "components").mkdir()
        (self.project / "app" / "page.tsx").write_text("<main />\n", encoding="utf-8")
        (self.project / "components" / "Header.tsx").write_text('<p data-chat="disclosure">AI</p>\n', encoding="utf-8")
        ok = self.check("--all")
        self.assertEqual(ok.returncode, 0, ok.stdout + ok.stderr)

        # Saving a file that does not contain the text is not refused.
        event = {"hook_event_name": "PreToolUse", "tool_name": "Write", "tool_input": {"file_path": str(self.project / "app" / "other.tsx"), "content": "<p>no marker</p>"}}
        saved = self.check(stdin=json.dumps(event))
        self.assertEqual(saved.returncode, 0, saved.stderr)

        (self.project / "components" / "Header.tsx").write_text("<p>AI</p>\n", encoding="utf-8")
        bad = self.check("--all")
        self.assertEqual(bad.returncode, 2, bad.stdout)
        self.assertIn("at least one must", bad.stdout)
        self.assertIn("E1", bad.stdout)

    def test_installer_keeps_an_existing_bundled_file(self) -> None:
        target = self.project / "scripts" / "chat"
        target.mkdir(parents=True)
        (target / "check-chat.py").write_text("print('mine')\n", encoding="utf-8")
        installed = subprocess.run([sys.executable, str(self.kit / "install.py"), str(self.project)], capture_output=True, text=True)
        self.assertEqual(installed.returncode, 0, installed.stderr)
        self.assertEqual((target / "check-chat.py").read_text(), "print('mine')\n")
        self.assertIn("Kept existing", installed.stdout)


if __name__ == "__main__":
    unittest.main()
