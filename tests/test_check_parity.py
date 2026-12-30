"""Shared check parity + skipped/deleted files + opt-in command_checks tests."""

from __future__ import annotations

import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CASES_PATH = ROOT / "tests" / "shared_check_cases.json"


def _load_checker():
    spec = importlib.util.spec_from_file_location("check_rules_mod", ROOT / "web" / "check_rules.py")
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(mod)
    return mod


class CheckParityAndRuntimeTest(unittest.TestCase):
    def test_shared_cases_in_python(self) -> None:
        mod = _load_checker()
        cases = json.loads(CASES_PATH.read_text(encoding="utf-8"))
        for case in cases:
            with self.subTest(case=case["name"]):
                self.assertTrue(any(mod.file_matches(p, case["file"]) for p in case["check"]["files"]))
                problems = mod.run_check(case["check"], case["file"], case["text"])
                if case["expectPass"]:
                    self.assertEqual(problems, [], f"expected pass for {case['name']}, got {problems}")
                else:
                    self.assertTrue(len(problems) > 0, f"expected fail for {case['name']}")

    def test_brace_globs(self) -> None:
        mod = _load_checker()
        self.assertTrue(mod.file_matches("app/**/*.{ts,tsx}", "app/page.tsx"))
        self.assertTrue(mod.file_matches("*.{jsx,tsx}", "components/Hero.jsx"))
        self.assertFalse(mod.file_matches("*.{jsx,tsx}", "components/Hero.css"))

    def test_skipped_large_file_deleted_file_and_command_check(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            proj = Path(tmp) / "proj"
            checks = proj / ".claude" / "checks"
            checks.mkdir(parents=True)
            checker = checks / "check_rules.py"
            checker.write_text((ROOT / "web" / "check_rules.py").read_text(encoding="utf-8"), encoding="utf-8")

            # Create a >2MB file so it gets reported as SKIPPED
            (proj / "huge.txt").write_bytes(b"a" * 2_050_000)
            # Record a previously tracked file in before.json that no longer exists (deleted)
            (checks / "before.json").write_text(json.dumps({"removed.txt": []}), encoding="utf-8")
            (checks / "rules.json").write_text(
                json.dumps(
                    {
                        "outcome": "Test",
                        "rules": [
                            {
                                "id": "r1",
                                "rule": "No forbidden word",
                                "enforced_by": "check",
                                "check": {
                                    "type": "must_not_contain",
                                    "values": ["forbidden"],
                                    "number": None,
                                    "files": ["*.txt"],
                                    "look_in": "whole_file",
                                    "pass_example": "ok",
                                    "fail_example": "forbidden",
                                },
                            }
                        ],
                        "command_checks": [
                            {"id": "c1", "label": "Failing opt-in test", "command": [sys.executable, "-c", "import sys; sys.exit(1)"], "enabled": True}
                        ],
                    }
                ),
                encoding="utf-8",
            )
            res = subprocess.run([sys.executable, str(checker), "--all"], capture_output=True, text=True)
            self.assertEqual(res.returncode, 2)
            self.assertIn("SKIPPED  huge.txt", res.stdout)
            self.assertIn("Deleted tracked file: removed.txt", res.stdout)
            self.assertIn("Command check failed (Failing opt-in test)", res.stdout)


if __name__ == "__main__":
    unittest.main()
