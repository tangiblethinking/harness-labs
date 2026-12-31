#!/usr/bin/env python3
"""Installs this harness into a project:  python3 install.py /path/to/project

Keeps what is already there: hooks and permissions are added to existing
settings, and the instructions go in a marked section of AGENTS.md. Running a
newer download again replaces the older version of this harness only, while
preserving any permissions the project owner configured themselves.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

KIT = Path(__file__).resolve().parent

AGENT_FOLDER = ".claude"
AGENT_FILE = "CLAUDE.md"
PROJECT_VARIABLE = "$CLAUDE_PROJECT_DIR"

START, END = "<!-- harness:start -->", "<!-- harness:end -->"
TRACKED_PERMS_FILE = "installed-permissions.json"


def load(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def put_section(target: Path, text: str) -> None:
    section = f"{START}\n{text.strip()}\n{END}"
    current = target.read_text(encoding="utf-8") if target.exists() else ""
    if START in current and END in current:
        current = re.sub(re.escape(START) + ".*?" + re.escape(END), lambda _: section, current, flags=re.S)
    else:
        current = (current.rstrip() + "\n\n" if current.strip() else "") + section + "\n"
    target.write_text(current, encoding="utf-8")


def main() -> int:
    if len(sys.argv) != 2 or not Path(sys.argv[1]).is_dir():
        print("Usage: python3 install.py /path/to/project")
        return 1
    if subprocess.run([sys.executable, str(KIT / "check_rules.py"), "--self-test"], check=False).returncode:
        print("Nothing was installed.")
        return 1
    project = Path(sys.argv[1]).resolve()
    checks = project / AGENT_FOLDER / "checks"
    settings_file = project / AGENT_FOLDER / "settings.json"
    settings = load(settings_file)
    new = json.loads((KIT / "settings.json").read_text(encoding="utf-8").replace("AGENT_FOLDER", f"{PROJECT_VARIABLE}/{AGENT_FOLDER}"))

    hooks = settings.setdefault("hooks", {})
    for event, groups in new["hooks"].items():
        hooks[event] = [g for g in hooks.get(event, []) if "check_rules.py" not in json.dumps(g)] + groups

    # Only remove permissions that this installer itself added on an earlier run.
    # Permissions the user already had in settings.json before installation are preserved.
    tracked_path = checks / TRACKED_PERMS_FILE
    if tracked_path.exists():
        prev_added = load(tracked_path)
    else:
        prev_added = {"deny": [], "ask": []}

    permissions = settings.setdefault("permissions", {})
    next_added: dict[str, list[str]] = {"deny": [], "ask": []}
    for mode in ("deny", "ask"):
        old_managed = set(prev_added.get(mode, []))
        user_kept = [t for t in permissions.get(mode, []) if t not in old_managed]
        user_set = set(user_kept)
        to_add = [t for t in new.get("permissions", {}).get(mode, []) if t not in user_set]
        next_added[mode] = to_add
        merged = user_kept + to_add
        if merged:
            permissions[mode] = merged
        elif mode in permissions:
            del permissions[mode]
    if not permissions:
        settings.pop("permissions", None)

    checks.mkdir(parents=True, exist_ok=True)
    for name in ("check_rules.py", "rules.json"):
        shutil.copyfile(KIT / name, checks / name)
    if (KIT / "LICENSE").exists():
        shutil.copyfile(KIT / "LICENSE", checks / "LICENSE")
    tracked_path.write_text(json.dumps(next_added, indent=2) + "\n", encoding="utf-8")
    settings_file.write_text(json.dumps(settings, indent=2) + "\n", encoding="utf-8")

    put_section(project / "AGENTS.md", (KIT / "AGENTS.md").read_text(encoding="utf-8"))
    put_section(project / AGENT_FILE, "@AGENTS.md")
    if (KIT / "CODEX.md").exists():
        put_section(project / "CODEX.md", (KIT / "CODEX.md").read_text(encoding="utf-8"))
    cursor_src = KIT / ".cursor" / "rules" / "harness.mdc"
    if cursor_src.exists():
        cursor_dst = project / ".cursor" / "rules" / "harness.mdc"
        cursor_dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(cursor_src, cursor_dst)
    ci_src = KIT / ".github" / "workflows" / "harness-check.yml"
    if ci_src.exists():
        ci_dst = project / ".github" / "workflows" / "harness-check.yml"
        ci_dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ci_src, ci_dst)

    # Check scripts and data files bundled with this harness. Existing project files are kept.
    bundled = load(KIT / "rules.json").get("bundled_files", [])
    placed, kept = [], []
    for item in bundled if isinstance(bundled, list) else []:
        if not isinstance(item, dict) or not isinstance(item.get("path"), str) or not isinstance(item.get("content"), str):
            continue
        rel = item["path"]
        parts = rel.split("/")
        if rel.startswith("/") or "\\" in rel or any(part in ("", ".", "..") for part in parts) or parts[0] in (".git", AGENT_FOLDER):
            continue
        target = project / rel
        if target.exists():
            kept.append(rel)
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(item["content"], encoding="utf-8")
        placed.append(rel)

    result = subprocess.run([sys.executable, str(checks / "check_rules.py"), "--all"], capture_output=True, text=True)
    before: dict[str, list[str]] = {}
    if result.returncode != 0:
        for line in result.stdout.splitlines():
            if not line.strip() or line.startswith("SKIPPED  ") or line.startswith("Command check "):
                continue
            if line.startswith("(project) "):
                before.setdefault("(project)", []).append(line)
            elif " " in line:
                name = line.split(" ", 1)[0]
                if (project / name).exists():
                    before.setdefault(name, []).append(line)
    (checks / "before.json").write_text(json.dumps(before, indent=2) + "\n", encoding="utf-8")

    print(f"Installed into {project}")
    if placed:
        print("Copied bundled check files: " + ", ".join(placed))
    if kept:
        print("Kept existing project files instead of bundled copies: " + ", ".join(kept))
    if before:
        print("Existing files that already break a rule (left alone until edited):")
        for lines in before.values():
            for line in lines:
                print(f"  - {line}")
    else:
        print("No existing file breaks a checked rule.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
