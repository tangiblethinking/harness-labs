#!/usr/bin/env python3
"""Installs this harness into a project:  python3 install.py /path/to/project

Keeps what is already there: hooks and permissions are added to existing
settings, and the instructions go in a marked section of AGENTS.md. Running a
newer download again replaces the older version of this harness only.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

KIT = Path(__file__).resolve().parent

# The only names tied to one agent app. The app looks in exactly these places,
# so other spellings would leave the rules switched off.
AGENT_FOLDER = ".claude"
AGENT_FILE = "CLAUDE.md"
PROJECT_VARIABLE = "$CLAUDE_PROJECT_DIR"

START, END = "<!-- harness:start -->", "<!-- harness:end -->"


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
    # A check that gets its own examples wrong is never installed.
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

    earlier = [r["permission"] for r in load(checks / "rules.json").get("rules", []) if r.get("permission")]
    permissions = settings.setdefault("permissions", {})
    for mode in ("deny", "ask"):
        old = {t for p in earlier if p["mode"] == mode for t in p["tools"]}
        kept = [t for t in permissions.get(mode, []) if t not in old]
        permissions[mode] = kept + [t for t in new.get("permissions", {}).get(mode, []) if t not in kept]
        if not permissions[mode]:
            del permissions[mode]
    if not permissions:
        del settings["permissions"]

    checks.mkdir(parents=True, exist_ok=True)
    for name in ("check_rules.py", "rules.json"):
        shutil.copyfile(KIT / name, checks / name)
    settings_file.write_text(json.dumps(settings, indent=2) + "\n", encoding="utf-8")

    put_section(project / "AGENTS.md", (KIT / "AGENTS.md").read_text(encoding="utf-8"))
    put_section(project / AGENT_FILE, "@AGENTS.md")  # points the app at the file above

    # Problems that are already there are reported, not blamed on the agent.
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(checks))
    import check_rules
    found = check_rules.scan(project, check_rules.load_rules())
    (checks / "before.json").write_text(json.dumps(found, indent=2) + "\n", encoding="utf-8")

    print(f"Installed in {project}. Start a new agent chat in this project to turn it on.")
    print("Files already in the project that break a checked rule:")
    print("\n".join(p for problems in found.values() for p in dict.fromkeys(problems)) or "None.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
