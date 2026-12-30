"""Tests running check_rules.py and install.py across diverse project fixtures."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FIXTURES = ROOT / "tests" / "fixtures"
WEB = ROOT / "web"


def _install_kit(project_dir: Path, rules: list[dict]) -> subprocess.CompletedProcess:
    kit = project_dir.parent / "kit"
    kit.mkdir(exist_ok=True)
    for name in ("check_rules.py", "install.py"):
        shutil.copyfile(WEB / name, kit / name)
    shutil.copyfile(ROOT / "LICENSE", kit / "LICENSE")
    (kit / "AGENTS.md").write_text("# Fixture project\n\n## Outcome\n\nPass checks.\n", encoding="utf-8")
    (kit / "rules.json").write_text(json.dumps({"outcome": "Pass checks", "rules": rules}, indent=2), encoding="utf-8")
    (kit / "settings.json").write_text(
        json.dumps(
            {
                "hooks": {
                    "PreToolUse": [
                        {"matcher": "Write|Edit|Bash", "hooks": [{"type": "command", "command": 'python3 "AGENT_FOLDER/checks/check_rules.py" || exit 2', "timeout": 120}]}
                    ],
                    "Stop": [
                        {"hooks": [{"type": "command", "command": 'python3 "AGENT_FOLDER/checks/check_rules.py" || exit 2', "timeout": 120}]}
                    ],
                }
            },
            indent=2,
        ),
        encoding="utf-8",
    )
    return subprocess.run([sys.executable, str(kit / "install.py"), str(project_dir)], capture_output=True, text=True)


class ProjectFixturesTest(unittest.TestCase):
    def test_nextjs_fixture_install_and_check(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            proj = Path(tmp) / "nextjs-app"
            shutil.copytree(FIXTURES / "nextjs-app", proj)
            rules = [
                {
                    "id": "r1",
                    "rule": "No raw console.log in TSX files",
                    "enforced_by": "check",
                    "check": {
                        "type": "must_not_contain",
                        "values": ["console.log("],
                        "number": None,
                        "files": ["*.tsx"],
                        "look_in": "whole_file",
                        "pass_example": "export default function Page() { return <main />; }",
                        "fail_example": "export default function Page() { console.log(1); return <main />; }",
                    },
                }
            ]
            res = _install_kit(proj, rules)
            self.assertEqual(res.returncode, 0, res.stderr + res.stdout)
            check_res = subprocess.run(
                [sys.executable, str(proj / ".claude/checks/check_rules.py"), "--all"],
                capture_output=True,
                text=True,
            )
            self.assertEqual(check_res.returncode, 0, check_res.stdout + check_res.stderr)

    def test_python_pipeline_fixture_install_and_check(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            proj = Path(tmp) / "python-pipeline"
            shutil.copytree(FIXTURES / "python-pipeline", proj)
            rules = [
                {
                    "id": "r1",
                    "rule": "Metrics CSV must contain revenue column",
                    "enforced_by": "check",
                    "check": {
                        "type": "must_contain",
                        "values": ["revenue"],
                        "number": None,
                        "files": ["*.csv"],
                        "look_in": "whole_file",
                        "pass_example": "date,region,revenue,orders\n2026-12-30,west,100,2\n",
                        "fail_example": "date,notes\n2026-12-30,none\n",
                    },
                }
            ]
            res = _install_kit(proj, rules)
            self.assertEqual(res.returncode, 0, res.stderr + res.stdout)
            check_res = subprocess.run(
                [sys.executable, str(proj / ".claude/checks/check_rules.py"), "--all"],
                capture_output=True,
                text=True,
            )
            # bad.csv lacks revenue, so --all flags it
            self.assertEqual(check_res.returncode, 2)
            self.assertIn("bad.csv", check_res.stdout)

    def test_content_repo_fixture_install_and_check(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            proj = Path(tmp) / "content-repo"
            shutil.copytree(FIXTURES / "content-repo", proj)
            rules = [
                {
                    "id": "r1",
                    "rule": "Never promise guarantees in posts",
                    "enforced_by": "check",
                    "check": {
                        "type": "must_not_contain",
                        "values": ["guarantee"],
                        "number": None,
                        "files": ["*.md"],
                        "look_in": "whole_file",
                        "pass_example": "Our workflow helps teams review edits.",
                        "fail_example": "We guarantee perfection.",
                    },
                }
            ]
            res = _install_kit(proj, rules)
            self.assertEqual(res.returncode, 0, res.stderr + res.stdout)
            check_res = subprocess.run(
                [sys.executable, str(proj / ".claude/checks/check_rules.py"), "--all"],
                capture_output=True,
                text=True,
            )
            self.assertEqual(check_res.returncode, 2)
            self.assertIn("bad.md", check_res.stdout)


if __name__ == "__main__":
    unittest.main()
