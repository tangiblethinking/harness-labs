#!/usr/bin/env python3
"""Checks an AI agent's work against the accepted rules in rules.json.

The agent's app runs this by itself:
  PreToolUse  refuses a Write or Edit that would add a new problem, and any
              change to the rules themselves
  Stop        refuses "done" while files break a rule, however they were made

By hand:  python3 check_rules.py --all        checks the whole project
          python3 check_rules.py --self-test  tries every check on its examples
Exit code 2 means refused. Standard library only; Python 3.9 or later.
"""

from __future__ import annotations

import json
import os
import re
import sys
import tempfile
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent  # installed as <project>/<agent folder>/checks
AGENT_FOLDER = HERE.parent
SKIP_DIRS = {"node_modules", ".git", AGENT_FOLDER.name, ".next", ".venv", "venv", "__pycache__"}
LATE = {"must_contain", "must_match", "min_words"}  # judged when work is finished, not on each save
MAX_BYTES = 2_000_000
MAX_STOP_REFUSALS = 5


def visible_text(name: str, text: str) -> str:
    if not re.search(r"\.html?$", name, re.I):
        return text
    text = re.sub(r"<!--.*?-->", " ", text, flags=re.S)
    text = re.sub(r"<(script|style)\b.*?</\1\s*>", " ", text, flags=re.S | re.I)
    text = re.sub(r"<[^>]*>", " ", text)
    for code, char in (("&nbsp;", " "), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", '"'), ("&#39;", "'"), ("&amp;", "&")):
        text = text.replace(code, char)
    return text


def file_matches(pattern: str, path: str) -> bool:
    pattern = re.sub(r"^\.?/", "", pattern)
    target = path if "/" in pattern else path.rsplit("/", 1)[-1]
    special = {"**/": "(?:.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]"}
    parts = re.split(r"(\*\*/|\*\*|\*|\?)", pattern)
    return bool(re.fullmatch("".join(special.get(p, re.escape(p)) for p in parts), target, re.I))


def run_check(check: dict, name: str, text: str) -> list[str]:
    body = visible_text(name, text) if check["look_in"] == "visible_text" else text
    kind, values, number = check["type"], check["values"], check["number"]
    flat = re.sub(r"\s+", " ", body.lower())

    def has(value: str) -> bool:
        return re.sub(r"\s+", " ", value.lower()) in flat

    def found() -> list[str]:
        matches = re.finditer(values[0], body, re.I | re.M | re.A)
        return [m.group(1) if m.re.groups and m.group(1) is not None else m.group(0) for m in matches]

    def words() -> int:
        return len([w for w in body.split() if re.search(r"[^\s!-/:-@\[-`{-~]", w)])

    if kind == "must_contain":
        return [] if any(map(has, values)) else ["does not contain " + " or ".join(f'"{v}"' for v in values)]
    if kind == "must_not_contain":
        return [f'contains "{v}"' for v in values if has(v)]
    if kind == "must_match":
        return [] if found() else ["is missing something required"]
    if kind == "must_not_match":
        return [f'contains "{v[:80]}"' for v in found()]
    if kind == "max_count":
        return [f"has more than {number}"] if len(found()) > number else []
    if kind == "only_allowed":
        allowed = {v.lower() for v in values[1:]}
        return [f'contains "{v[:80]}", which is not allowed' for v in found() if v.lower() not in allowed]
    if kind == "max_words":
        return [f"has more than {number} words"] if words() > number else []
    if kind == "min_words":
        return [f"has fewer than {number} words"] if words() < number else []
    raise ValueError(f"unknown check type {kind}")


def load_rules() -> list[dict]:
    return [r for r in json.loads((HERE / "rules.json").read_text(encoding="utf-8"))["rules"] if r.get("check")]


def problems_in(path: str, text: str, rules: list[dict], finished: bool) -> list[str]:
    if path.rsplit("/", 1)[-1].lower() == "agents.md":
        return []
    return [
        f"{path} {problem}. Rule: {rule['rule']}"
        for rule in rules
        if (finished or rule["check"]["type"] not in LATE) and any(file_matches(p, path) for p in rule["check"]["files"])
        for problem in run_check(rule["check"], path, text)
    ]


def read(path: Path) -> str | None:
    """The file's text, or None when it is not a text file this can check."""
    try:
        if path.stat().st_size > MAX_BYTES:
            return None
        data = path.read_bytes()
    except OSError:
        return None
    return None if b"\0" in data else data.decode("utf-8", errors="replace")


def scan(root: Path, rules: list[dict]) -> dict[str, list[str]]:
    found = {}
    for folder, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for file in files:
            path = Path(folder) / file
            name = path.relative_to(root).as_posix()
            if any(file_matches(p, name) for r in rules for p in r["check"]["files"]):
                text = read(path)
                problems = problems_in(name, text, rules, True) if text is not None else []
                if problems:
                    found[name] = problems
    return found


def added(new: list[str], old: list[str]) -> list[str]:
    return list(dict.fromkeys((Counter(new) - Counter(old)).elements()))


def refuse(lines: list[str]) -> int:
    print("Refused: this breaks the project's rules. Fix every item, then try again.", file=sys.stderr)
    for line in lines[:40]:
        print(f"- {line}", file=sys.stderr)
    return 2


def self_test() -> list[str]:
    bad = []
    for rule in load_rules():
        check = rule["check"]
        name = "example.html" if any(re.search(r"\.html?$", f, re.I) for f in check["files"]) else "example.txt"
        if run_check(check, name, check["pass_example"]):
            bad.append(f"refuses its good example: {rule['rule']}")
        if not run_check(check, name, check["fail_example"]):
            bad.append(f"allows its bad example: {rule['rule']}")
    return bad


def before_tool(event: dict, root: Path) -> int:
    data = event.get("tool_input", {})
    if event.get("tool_name") == "Bash":
        if re.search(re.escape(AGENT_FOLDER.name) + r"/(checks|settings)", data.get("command", "")):
            return refuse(["Commands may not touch the rules or their settings. Only a person may change them."])
        return 0
    path = (root / data["file_path"]).resolve()
    locked = [HERE, AGENT_FOLDER / "settings.json", AGENT_FOLDER / "settings.local.json"]
    if any(path == p or p in path.parents for p in locked):
        return refuse([f"{path.name} is part of the rules setup. Only a person may change it."])
    if root not in path.parents:
        return 0
    old = (read(path) or "") if path.is_file() else ""
    if "content" in data:
        new = data["content"]
    else:
        before, after = data.get("old_string", ""), data.get("new_string", "")
        new = old.replace(before, after, -1 if data.get("replace_all") else 1) if before else after
    rules, name = load_rules(), path.relative_to(root).as_posix()
    problems = added(problems_in(name, new, rules, False), problems_in(name, old, rules, False) if old else [])
    return refuse(problems) if problems else 0


def before_stop(event: dict, root: Path) -> int:
    before_file = HERE / "before.json"
    earlier = json.loads(before_file.read_text(encoding="utf-8")) if before_file.exists() else {}
    lines = [p for name, found in scan(root, load_rules()).items() for p in added(found, earlier.get(name, []))]
    if not lines:
        return 0
    session = re.sub(r"[^\w-]", "", str(event.get("session_id", ""))) or "none"
    counter = Path(tempfile.gettempdir()) / "harness-check" / session
    count = int(counter.read_text()) if event.get("stop_hook_active") and counter.exists() else 0
    if count >= MAX_STOP_REFUSALS:
        print(json.dumps({"systemMessage": "RULES NOT MET. The agent could not fix: " + "; ".join(lines[:10])}))
        return 0
    counter.parent.mkdir(parents=True, exist_ok=True)
    counter.write_text(str(count + 1))
    return refuse(lines)


def main() -> int:
    root = AGENT_FOLDER.parent
    if "--self-test" in sys.argv:
        bad = self_test()
        print("\n".join(f"BROKEN CHECK  {b}" for b in bad) or "Every check passed its own examples.")
        return 2 if bad else 0
    if "--all" in sys.argv:
        found = scan(root, load_rules())
        print("\n".join(p for problems in found.values() for p in dict.fromkeys(problems)) or "No file breaks a checked rule.")
        return 2 if found else 0
    event = json.load(sys.stdin)
    kind = event.get("hook_event_name")
    return before_tool(event, root) if kind == "PreToolUse" else before_stop(event, root) if kind == "Stop" else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:  # a broken checker must block, not wave work through
        print(f"The rules checker could not run: {error!r}", file=sys.stderr)
        sys.exit(2)
