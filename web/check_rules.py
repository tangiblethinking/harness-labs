#!/usr/bin/env python3
"""Checks an AI agent's work against the accepted rules in rules.json.

The agent's app runs this by itself:
  PreToolUse  refuses a Write or Edit that would add a new problem, and any
              change to the rules themselves
  Stop        refuses "done" while files break a rule, however they were made,
              reports skipped large files and deleted tracked files, and runs
              any opt-in command checks (tests/linters)

By hand:  python3 check_rules.py --all        checks the whole project
          python3 check_rules.py --self-test  tries every check on its examples
Exit code 2 means refused. Standard library only; Python 3.9 or later.
"""

from __future__ import annotations

import csv
import io
import json
import os
import re
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from collections import Counter
from pathlib import Path

HERE = Path(__file__).resolve().parent
AGENT_FOLDER = HERE.parent
SKIP_DIRS = {"node_modules", ".git", AGENT_FOLDER.name, ".next", ".venv", "venv", "__pycache__"}
LATE = {"must_contain", "must_contain_all", "must_match", "min_words", "csv_required_columns", "json_required_keys"}
MAX_BYTES = 2_000_000
MAX_STOP_REFUSALS = 5
PROJECT = "(project)"


def is_any_file(check: dict) -> bool:
    """A check that passes when at least one matching file meets it."""
    return check.get("match") == "any_file" or check.get("scope") == "any_file"


def visible_text(name: str, text: str) -> str:
    if not re.search(r"\.html?$", name, re.I):
        return text
    text = re.sub(r"<!--.*?-->", " ", text, flags=re.S)
    text = re.sub(r"<(script|style)\b.*?</\1\s*>", " ", text, flags=re.S | re.I)
    text = re.sub(r"<[^>]*>", " ", text)
    for code, char in (("&nbsp;", " "), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", '"'), ("&#39;", "'"), ("&amp;", "&")):
        text = text.replace(code, char)
    return text


def expand_braces(pattern: str) -> list[str]:
    m = re.search(r"\{([^{}]+)\}", pattern)
    if not m:
        return [pattern]
    prefix, suffix = pattern[: m.start()], pattern[m.end() :]
    out: list[str] = []
    for part in m.group(1).split(","):
        out.extend(expand_braces(prefix + part.strip() + suffix))
    return out


def file_matches(pattern: str, path: str) -> bool:
    clean_path = re.sub(r"^\.?/", "", path)
    special = {"**/": "(?:.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]"}
    for pat in expand_braces(pattern.strip()):
        pat = re.sub(r"^\.?/", "", pat)
        target = clean_path if "/" in pat else clean_path.rsplit("/", 1)[-1]
        parts = re.split(r"(\*\*/|\*\*|\*|\?)", pat)
        if re.fullmatch("".join(special.get(p, re.escape(p)) for p in parts), target, re.I):
            return True
    return False


def extract_scope(scope: str | None, name: str, text: str) -> str:
    if not scope or scope == "whole_file":
        return text
    if scope == "first_heading":
        md = re.search(r"^#{1,6}\s+(.+)$", text, flags=re.M)
        if md:
            return md.group(1).strip()
        html = re.search(r"<h[1-6]\b[^>]*>([\s\S]*?)</h[1-6]>", text, flags=re.I)
        if html:
            return re.sub(r"\s+", " ", re.sub(r"<[^>]*>", " ", html.group(1))).strip()
        return ""
    if scope == "headings":
        md = [m.group(1).strip() for m in re.finditer(r"^#{1,6}\s+(.+)$", text, flags=re.M)]
        html = [
            re.sub(r"\s+", " ", re.sub(r"<[^>]*>", " ", m.group(1))).strip()
            for m in re.finditer(r"<h[1-6]\b[^>]*>([\s\S]*?)</h[1-6]>", text, flags=re.I)
        ]
        return "\n".join(md + html)
    if scope == "frontmatter":
        fm = re.match(r"^---\r?\n([\s\S]*?)\r?\n---", text)
        return fm.group(1) if fm else ""
    if scope == "csv_header":
        for line in text.splitlines():
            if line.strip():
                return line
        return ""
    return text


def _parse_csv_header(text: str) -> list[str]:
    for line in text.splitlines():
        if line.strip():
            row = next(csv.reader(io.StringIO(line)), [])
            return [c.strip() for c in row]
    return []


def _has_json_path(obj: object, dot_path: str) -> bool:
    cur = obj
    for part in dot_path.split("."):
        if not isinstance(cur, dict) or part not in cur:
            return False
        cur = cur[part]
    return True


def _check_img_alt(text: str) -> list[str]:
    problems: list[str] = []
    for m in re.finditer(r"<(img|Image)\b([^>]*)>", text):
        tag_name, attrs = m.group(1), m.group(2) or ""
        alt_match = re.search(r'''\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|\{([^}]*)\})''', attrs, flags=re.I)
        if not alt_match:
            problems.append(f"<{tag_name}> tag is missing alt text")
        else:
            val = (alt_match.group(1) or alt_match.group(2) or alt_match.group(3) or "").strip()
            if not val or val in ('""', "''"):
                problems.append(f"<{tag_name}> tag has empty alt text")
    return problems


def run_check(check: dict, name: str, text: str) -> list[str]:
    raw_body = visible_text(name, text) if check.get("look_in") == "visible_text" else text
    body = extract_scope(check.get("scope"), name, raw_body)
    kind = check["type"]
    values = check.get("values") or []
    number = check.get("number")
    cs = bool(check.get("case_sensitive"))

    def norm(s: str) -> str:
        return re.sub(r"\s+", " ", s if cs else s.lower())

    flat = norm(body)

    def has(value: str) -> bool:
        return norm(value) in flat

    def found() -> list[str]:
        flags = (re.M | re.A) if cs else (re.I | re.M | re.A)
        matches = re.finditer(values[0], body, flags)
        return [m.group(1) if m.re.groups and m.group(1) is not None else m.group(0) for m in matches]

    def words() -> int:
        return len([w for w in body.split() if re.search(r"[^\s!-/:-@\[-\x60{-~]", w)])

    if kind == "must_contain":
        return [] if any(map(has, values)) else ["does not contain " + " or ".join(f'"{v}"' for v in values)]
    if kind == "must_contain_all":
        missing = [v for v in values if not has(v)]
        return [f"is missing required text: {', '.join(chr(34) + v + chr(34) for v in missing)}"] if missing else []
    if kind == "must_not_contain":
        return [f'contains "{v}"' for v in values if has(v)]
    if kind == "must_match":
        return [] if found() else ["is missing something required"]
    if kind == "must_not_match":
        return [f'contains "{v[:80]}"' for v in found()]
    if kind == "max_count":
        return [f"has more than {number}"] if len(found()) > number else []
    if kind == "only_allowed":
        allowed = {v if cs else v.lower() for v in values[1:]}
        return [f'contains "{v[:80]}", which is not allowed' for v in found() if (v if cs else v.lower()) not in allowed]
    if kind == "max_words":
        return [f"has more than {number} words"] if words() > number else []
    if kind == "min_words":
        return [f"has fewer than {number} words"] if words() < number else []
    if kind == "csv_required_columns":
        cols = [c if cs else c.lower() for c in _parse_csv_header(text)]
        missing = [v for v in values if (v.strip() if cs else v.strip().lower()) not in cols]
        return [f"CSV is missing required columns: {', '.join(missing)}"] if missing else []
    if kind == "json_required_keys":
        try:
            parsed = json.loads(text)
        except json.JSONDecodeError:
            return ["is not valid JSON"]
        if not isinstance(parsed, dict):
            return ["JSON root must be an object"]
        missing = [k for k in values if not _has_json_path(parsed, k.strip())]
        return [f"JSON is missing required keys: {', '.join(missing)}"] if missing else []
    if kind == "img_alt_required":
        return _check_img_alt(text)
    raise ValueError(f"unknown check type {kind}")


def load_rules_doc() -> dict:
    return json.loads((HERE / "rules.json").read_text(encoding="utf-8"))


def load_rules() -> list[dict]:
    return [r for r in load_rules_doc().get("rules", []) if r.get("check")]


def problems_in(path: str, text: str, rules: list[dict], finished: bool) -> list[str]:
    if path.rsplit("/", 1)[-1].lower() == "agents.md":
        return []
    return [
        f"{path} {problem}. Rule: {rule['rule']}"
        for rule in rules
        if not is_any_file(rule["check"])
        and (finished or rule["check"]["type"] not in LATE)
        and any(file_matches(p, path) for p in rule["check"]["files"])
        for problem in run_check(rule["check"], path, text)
    ]


def read_with_status(path: Path) -> tuple[str | None, str | None]:
    """Returns (text, skip_reason)."""
    try:
        size = path.stat().st_size
        if size > MAX_BYTES:
            return None, f"exceeds {MAX_BYTES} bytes ({size} bytes)"
        data = path.read_bytes()
    except OSError as err:
        return None, f"unreadable ({err})"
    if b"\0" in data:
        return None, "binary file"
    return data.decode("utf-8", errors="replace"), None


def read(path: Path) -> str | None:
    text, _ = read_with_status(path)
    return text


def any_file_problems(root: Path, rules: list[dict]) -> list[str]:
    """Rules that need at least one matching file to meet them. Checked only when finishing."""
    problems: list[str] = []
    for rule in rules:
        check = rule["check"]
        if not is_any_file(check):
            continue
        satisfied = False
        for folder, dirs, files in os.walk(root):
            dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
            for file in files:
                path = Path(folder) / file
                name = path.relative_to(root).as_posix()
                if name.rsplit("/", 1)[-1].lower() == "agents.md":
                    continue
                if not any(file_matches(p, name) for p in check["files"]):
                    continue
                text, _ = read_with_status(path)
                if text is not None and not run_check(check, name, text):
                    satisfied = True
                    break
            if satisfied:
                break
        if not satisfied:
            where = ", ".join(check["files"])
            problems.append(f"{PROJECT} no file matching {where} meets the rule (at least one must). Rule: {rule['rule']}")
    return problems


def scan_detailed(root: Path, rules: list[dict]) -> tuple[dict[str, list[str]], list[str]]:
    found: dict[str, list[str]] = {}
    skipped: list[str] = []
    for folder, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for file in files:
            path = Path(folder) / file
            name = path.relative_to(root).as_posix()
            if any(file_matches(p, name) for r in rules for p in r["check"]["files"]):
                text, reason = read_with_status(path)
                if text is None:
                    skipped.append(f"{name} ({reason})")
                    continue
                problems = problems_in(name, text, rules, True)
                if problems:
                    found[name] = problems
    project = any_file_problems(root, rules)
    if project:
        found[PROJECT] = project
    return found, skipped


def scan(root: Path, rules: list[dict]) -> dict[str, list[str]]:
    found, _ = scan_detailed(root, rules)
    return found


def run_command_checks(root: Path, doc: dict) -> list[str]:
    failures: list[str] = []
    for item in doc.get("command_checks", []):
        if not item or not item.get("enabled"):
            continue
        cmd = item.get("command")
        if not isinstance(cmd, list) or not cmd:
            continue
        label = item.get("label") or " ".join(str(x) for x in cmd)
        try:
            res = subprocess.run(cmd, cwd=root, capture_output=True, text=True, timeout=60)
            if res.returncode != 0:
                detail = (res.stderr or res.stdout or "").strip().splitlines()
                tail = detail[-1][:140] if detail else f"exit {res.returncode}"
                failures.append(f"Command check failed ({label}): {tail}")
        except Exception as err:
            failures.append(f"Command check error ({label}): {err}")
    return failures


def summarize_problems(problems: list[str]) -> list[str]:
    counts = Counter(problems)
    return [f"{p} ({counts[p]} occurrences)" if counts[p] > 1 else p for p in dict.fromkeys(problems)]


def added(new: list[str], old: list[str]) -> list[str]:
    return summarize_problems(list((Counter(new) - Counter(old)).elements()))



AUDIT_LOG = HERE / "audit.jsonl"


def log_audit(event_kind: str, decision: str, detail: dict) -> None:
    try:
        entry = {
            "ts": datetime.now(timezone.utc).isoformat(),
            "event": event_kind,
            "decision": decision,
            **detail,
        }
        with AUDIT_LOG.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(entry, sort_keys=True) + "\n")
    except OSError:
        pass

def refuse(lines: list[str]) -> int:
    print("Refused: this breaks the project's rules. Fix every item, then try again.", file=sys.stderr)
    for line in lines[:40]:
        print(f"- {line}", file=sys.stderr)
    return 2


def self_test() -> list[str]:
    bad = []
    for rule in load_rules():
        c = rule["check"]
        name = "example.html" if any(re.search(r"\.html?$", f, re.I) for f in c["files"]) else "example.txt"
        if run_check(c, name, c["pass_example"]):
            bad.append(f"{rule['id']} refuses its own good example")
        if not run_check(c, name, c["fail_example"]):
            bad.append(f"{rule['id']} allows its own bad example")
    return bad


def protected(path: Path, root: Path) -> bool:
    return path == root / "AGENTS.md" or path == root / "CLAUDE.md" or path.is_relative_to(AGENT_FOLDER)


def before_tool(event: dict, root: Path) -> int:
    tool, data = event.get("tool_name", ""), event.get("tool_input") or {}
    if tool == "Bash":
        command = str(data.get("command", ""))
        if any(name in command for name in (AGENT_FOLDER.name, "check_rules.py", "rules.json", "AGENTS.md", "CLAUDE.md")):
            log_audit("PreToolUse", "refuse", {"tool": tool, "reason": "protected harness file"})
            return refuse(["Only a person may change the harness files."])
        log_audit("PreToolUse", "allow", {"tool": tool})
        return 0
    if tool not in ("Write", "Edit", "MultiEdit", "NotebookEdit"):
        return 0
    raw = data.get("file_path") or data.get("notebook_path")
    if not raw:
        return 0
    path = Path(raw)
    path = (path if path.is_absolute() else root / path).resolve()
    if protected(path, root):
        log_audit("PreToolUse", "refuse", {"tool": tool, "path": str(raw), "reason": "protected harness file"})
        return refuse(["Only a person may change the harness files."])
    if not path.is_relative_to(root):
        return 0
    old = read(path) if path.exists() else ""
    if tool == "Write":
        new = str(data.get("content", ""))
    elif tool == "MultiEdit":
        if old is None:
            return 0
        new = old
        for edit in data.get("edits") or []:
            t, r = str(edit.get("old_string", "")), str(edit.get("new_string", ""))
            new = new.replace(t, r) if edit.get("replace_all") else new.replace(t, r, 1)
    elif tool == "NotebookEdit":
        new = (old or "") + "\n" + str(data.get("new_source", ""))
    else:
        if old is None:
            return 0
        target, replacement = str(data.get("old_string", "")), str(data.get("new_string", ""))
        new = old.replace(target, replacement) if data.get("replace_all") else old.replace(target, replacement, 1)
    rules, name = load_rules(), path.relative_to(root).as_posix()
    problems = added(problems_in(name, new, rules, False), problems_in(name, old, rules, False) if old else [])
    if problems:
        log_audit("PreToolUse", "refuse", {"tool": tool, "path": name, "problems": problems[:10]})
        return refuse(problems)
    log_audit("PreToolUse", "allow", {"tool": tool, "path": name})
    return 0


def detect_deleted_files(root: Path, earlier: dict) -> list[str]:
    deleted: list[str] = []
    for rel in earlier.keys():
        if rel == PROJECT:
            continue
        if not (root / rel).exists():
            deleted.append(f"Deleted tracked file: {rel}")
    return deleted


def before_stop(event: dict, root: Path) -> int:
    before_file = HERE / "before.json"
    earlier = json.loads(before_file.read_text(encoding="utf-8")) if before_file.exists() else {}
    doc = load_rules_doc()
    rules = [r for r in doc.get("rules", []) if r.get("check")]
    found, skipped = scan_detailed(root, rules)
    lines = [p for name, items in found.items() for p in added(items, earlier.get(name, []))]
    lines.extend(detect_deleted_files(root, earlier))
    lines.extend(run_command_checks(root, doc))
    if skipped:
        print("Notice: skipped files that could not be checked: " + ", ".join(skipped[:10]), file=sys.stderr)
    if not lines:
        log_audit("Stop", "allow", {"skipped": len(skipped)})
        return 0
    session = re.sub(r"[^\w-]", "", str(event.get("session_id", ""))) or "none"
    counter = Path(tempfile.gettempdir()) / "harness-check" / session
    count = int(counter.read_text()) if event.get("stop_hook_active") and counter.exists() else 0
    if count >= MAX_STOP_REFUSALS:
        print(json.dumps({"systemMessage": "RULES NOT MET. The agent could not fix: " + "; ".join(lines[:10])}))
        return 0
    counter.parent.mkdir(parents=True, exist_ok=True)
    counter.write_text(str(count + 1))
    log_audit("Stop", "refuse", {"problems": lines[:10], "skipped": len(skipped)})
    return refuse(lines)


def main() -> int:
    root = AGENT_FOLDER.parent
    if "--self-test" in sys.argv:
        bad = self_test()
        print("\n".join(f"BROKEN CHECK  {b}" for b in bad) or "Every check passed its own examples.")
        return 2 if bad else 0
    if "--all" in sys.argv:
        doc = load_rules_doc()
        rules = [r for r in doc.get("rules", []) if r.get("check")]
        found, skipped = scan_detailed(root, rules)
        cmd_failures = run_command_checks(root, doc)
        before_file = HERE / "before.json"
        earlier = json.loads(before_file.read_text(encoding="utf-8")) if before_file.exists() else {}
        deleted = detect_deleted_files(root, earlier)
        out = [p for problems in found.values() for p in summarize_problems(problems)] + deleted + cmd_failures
        for item in skipped:
            print(f"SKIPPED  {item}")
        log_audit("cli_all", "refuse" if out else "allow", {"problems": len(out), "skipped": len(skipped)})
        print("\n".join(out) or "No file breaks a checked rule.")
        return 2 if out else 0
    event = json.load(sys.stdin)
    kind = event.get("hook_event_name")
    return before_tool(event, root) if kind == "PreToolUse" else before_stop(event, root) if kind == "Stop" else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:
        print(f"The rules checker could not run: {error!r}", file=sys.stderr)
        sys.exit(2)
