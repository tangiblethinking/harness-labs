import assert from "node:assert/strict";
import test from "node:test";
import * as core from "../web/core.js";

const check = (extra = {}) => ({
  type: "must_contain", values: ["marker"], number: null, files: ["app/**/*.tsx"],
  pass_example: "marker", fail_example: "nothing", look_in: "everything", ...extra,
});

test("imported rule ids survive export, and new rules get unused rN ids", () => {
  const s = core.newState();
  const res = core.importRulesJson(s, JSON.stringify({
    schema_version: 2,
    rules: [
      { id: "A1", rule: "A1 [Must pass before finishing] One", enforced_by: "check", check: check() },
      { id: "A5.2", rule: "A5.2 [Blocked on save] Two", enforced_by: "check", check: check({ type: "must_not_contain", pass_example: "nothing", fail_example: "marker" }) },
      { id: "r1", rule: "r1 [Judged by a person] Three", enforced_by: "person" },
    ],
  }));
  assert.equal(res.ok, true);
  const added = core.propose(s, "A brand new rule", "You wrote it");
  assert.notEqual(added.id, "r1");
  core.acceptRule(s, added.id);
  const out = JSON.parse(core.exportRulesJson(s));
  assert.deepEqual(out.rules.map((r) => r.id), ["A1", "A5.2", "r1", added.id]);
  const again = core.newState();
  core.importRulesJson(again, core.exportRulesJson(s));
  assert.deepEqual(JSON.parse(core.exportRulesJson(again)).rules.map((r) => r.id), ["A1", "A5.2", "r1", added.id]);
});

test("must-pass rules without a file check are command-enforced, and tiers are labeled", () => {
  const s = core.newState();
  core.importRulesJson(s, JSON.stringify({
    rules: [
      { id: "B1", rule: "B1 [Blocked on save] No bad text", enforced_by: "check", check: check({ type: "must_not_contain", pass_example: "nothing", fail_example: "marker" }) },
      { id: "B2", rule: "B2 [Must pass before finishing] Run the browser check", enforced_by: "person" },
      { id: "B3", rule: "B3 [Must pass before finishing] Command rule", enforced_by: "command" },
      { id: "B4", rule: "B4 [Judged by a person] Review this", enforced_by: "person" },
      { id: "B5", rule: "B5 [Must pass before finishing] Needs a marker somewhere", enforced_by: "check", check: check({ match: "any_file" }) },
    ],
    command_checks: [{ id: "cmd1", label: "Browser", command: ["node", "scripts/check.cjs"], enabled: true }],
  }));
  const out = JSON.parse(core.exportRulesJson(s));
  assert.deepEqual(out.rules.map((r) => [r.id, r.enforced_by, r.tier]), [
    ["B1", "check", "blocked"],
    ["B2", "command", "finish"],
    ["B3", "command", "finish"],
    ["B4", "person", "person"],
    ["B5", "check", "finish"],
  ]);
  assert.equal(out.rules[4].check.match, "any_file");
  const summary = core.enforcementSummary(s);
  assert.deepEqual(summary.tiers, { blocked: 1, finish: 3, person: 1 });
  const text = summary.prevented.concat(summary.detected, summary.people).join("\n");
  assert.doesNotMatch(text, /block new violations on file writes/);
  const md = core.makeFiles(s)["AGENTS.md"];
  assert.match(md, /## Blocked on save/);
  assert.match(md, /## Must pass before finishing/);
  assert.match(md, /## Judged by a person/);
  assert.match(md, /node scripts\/check\.cjs/);
  const finish = md.split("## Must pass before finishing")[1].split("## ")[0];
  assert.match(finish, /B2 /);
  assert.match(finish, /B3 /);
  assert.match(finish, /B5 /);
  const person = md.split("## Judged by a person")[1].split("## ")[0];
  assert.match(person, /B4 /);
  assert.doesNotMatch(person, /B2 /);
});

test("uploaded check scripts are bundled at the command paths and kept on re-export", () => {
  const s = core.newState();
  s.material = [
    { name: "check-chat.py", kind: "text", size: 10, text: "import json\nRULES = json.loads(open('chat-checks.json').read())\n" },
    { name: "chat-checks.json", kind: "text", size: 2, text: "[]\n" },
    { name: "notes.md", kind: "text", size: 2, text: "notes" },
  ];
  core.importRulesJson(s, JSON.stringify({
    rules: [{ id: "E1", rule: "E1 [Must pass before finishing] Check", enforced_by: "command" }],
    command_checks: [{ id: "cmd4", label: "Chat", command: ["python3", "scripts/chat/check-chat.py", "."], enabled: true }],
  }));
  const files = core.makeFiles(s, {});
  assert.equal(files["scripts/chat/check-chat.py"], s.material[0].text);
  assert.equal(files["scripts/chat/chat-checks.json"], "[]\n");
  assert.equal(files["notes.md"], undefined);
  const exported = JSON.parse(core.exportRulesJson(s));
  assert.deepEqual(exported.bundled_files.map((f) => f.path), ["scripts/chat/chat-checks.json", "scripts/chat/check-chat.py"]);
  const s2 = core.newState();
  core.importRulesJson(s2, JSON.stringify(exported));
  assert.equal(core.makeFiles(s2, {})["scripts/chat/check-chat.py"], s.material[0].text);
});

test("any-file preview passes when one uploaded project file meets the rule", () => {
  const s = core.newState();
  core.importRulesJson(s, JSON.stringify({
    rules: [{ id: "E1", rule: "E1 [Must pass before finishing] Marker", enforced_by: "check", check: check({ match: "any_file" }) }],
  }));
  s.projectFiles = [
    { path: "app/a.tsx", text: "nothing" },
    { path: "app/b.tsx", text: "marker" },
  ];
  assert.equal(core.testRulesAgainstFiles(s).findings.length, 0);
  s.projectFiles[1].text = "still nothing";
  assert.equal(core.testRulesAgainstFiles(s).findings.length, 1);
});
