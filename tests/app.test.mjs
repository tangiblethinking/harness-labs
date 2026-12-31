import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import * as core from "../web/core.js";
import { AiError, MODELS, PROVIDERS, SCHEMAS, ask, buildRequest, createKeyPool, fits, maskKey, nextMidnightPT, testKey } from "../web/ai.js";

const root = join(import.meta.dirname, "..");
const read = (path) => readFileSync(join(root, path), "utf8");
const programs = { "check_rules.py": read("web/check_rules.py"), "install.py": read("web/install.py") };

const analysis = (over = {}) => ({
  id: "r1", purpose: "p", premise: "p", evidence: [], verdict: "NO", verdict_reason: "It would slow every reply.", consequences: [], gaps: [],
  suggestion: { decision: "CHANGE", text: "The AI's better wording", gives_up: "speed" },
  test: { exact: false, explanation: "", pass_example: "", fail_example: "" }, questions: [], ...over,
});
const check = (over) => ({ type: "must_not_contain", values: ["guarantee"], number: null, files: ["*.html"], look_in: "visible_text", pass_example: "<p>We aim to help.</p>", fail_example: "<p>We guarantee results.</p>", ...over });

// ---------- tests and checks the owner approved ----------

test("accept, edit and delete work", () => {
  const s = core.newState();
  const [a, b, c, d] = ["one", "two", "three", "four"].map((t) => core.propose(s, t, "answer 1"));
  assert.ok(s.rules.every((r) => r.status === "draft"), "suggestions start undecided");

  core.acceptRule(s, a.id);
  assert.equal(a.status, "accepted");
  core.editRule(s, a.id, "one, changed");
  assert.deepEqual([a.text, a.status, a.edited], ["one, changed", "accepted", true], "editing an accepted rule keeps it accepted and in the files");
  assert.ok(Object.values(core.makeFiles(s)).join("").includes("one, changed"), "edited accepted rule remains in generated files");

  core.acceptRule(s, b.id);
  core.deleteRule(s, b.id);
  assert.ok(!Object.values(core.makeFiles(s)).join("").includes("two"), "a deleted rule leaves the files");
  core.restoreRule(s, b.id);
  assert.equal(b.status, "draft", "a restored rule must be decided again");

  // No reply from the AI can change a decision.
  core.attachAnalysis(s, c.id, "three", { ...analysis(), status: "accepted", decision: "accept" });
  core.attachEnforcement(s, c.id, "three", { kind: "person", reason: "", check: null, permission: null, approved: true });
  assert.deepEqual([c.status, c.text, c.enforcement], ["draft", "three", null]);
  core.acceptRule(s, c.id, true);
  assert.equal(c.text, "The AI's better wording", "the person can take the AI's version");

  core.attachAnalysis(s, d.id, "four", analysis());
  core.acceptRule(s, d.id);
  assert.deepEqual([d.text, d.concern], ["four", "It would slow every reply."], "or keep their own, with the concern on record");
  core.attachEnforcement(s, d.id, "four", { kind: "check", reason: "", check: check(), permission: null, approved: true });
  assert.equal(d.enforcement.approved, false, "the AI cannot approve its own check");

  // An answer about older wording is ignored.
  core.editRule(s, d.id, "four, changed");
  assert.equal(core.attachAnalysis(s, d.id, "four", analysis()), false);
});

test("files contain accepted rules only", () => {
  const s = core.newState();
  s.outcome = "Done";
  const [a, , c] = ["ACCEPTED rule", "UNDECIDED rule", "DELETED rule"].map((t) => core.propose(s, t, ""));
  core.acceptRule(s, a.id);
  core.acceptRule(s, c.id);
  core.deleteRule(s, c.id);
  const files = Object.values(core.makeFiles(s, programs)).join("");
  assert.ok(files.includes("ACCEPTED rule") && !files.includes("UNDECIDED") && !files.includes("DELETED"));
});

test("the app has only the approved boxes", () => {
  const source = read("web/app.js"), page = read("web/index.html");
  const approved = ["key", "keyFile", "outcome", "work", "links", "files", "projectFolder", "answer", "outcomeReply", "answer-${rule.id}-${i}", "newRule", "importRules", "edit-", "bad-", "good-", "mfiles-", "mvals-", "mnum-", "mgood-", "mbad-", "mtools-", "name", "metaVersion", "metaOwner", "metaApprover", "cmdCheck"];
  const made = [...source.matchAll(/\bbox\(["`]([^"`]+)["`]/g), ...source.matchAll(/h\("input", \{ id: "([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(made)].sort(), [...approved].sort());
  const other = source.replace(/function box[\s\S]*?\n\}/, "").match(/h\("(?:textarea|select)"|createElement\("(?:input|textarea|select)|contenteditable|innerHTML/gi);
  assert.equal(other, null, "every box goes through box()");
  assert.ok(!/<(input|textarea|select)\b/i.test(page));
});

test("no AI key is in any project file", () => {
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { cwd: root, encoding: "utf8" }).split("\n").filter((f) => f && existsSync(join(root, f)));
  const key = /AIza[\w-]{30,}|\bAQ\.[\w-]{20,}|sk-ant-[\w-]{12,}/;
  assert.ok(key.test("AIza" + "x".repeat(35)) && key.test("AQ." + "x".repeat(40)));
  for (const f of files) assert.ok(!key.test(read(f)), `${f} contains a key`);
});

test("the app contacts only approved services", () => {
  const approved = ["generativelanguage.googleapis.com", "aistudio.google.com", "platform.openai.com", "console.anthropic.com", "console.x.ai"];
  for (const f of readdirSync(join(root, "web")).filter((x) => x !== "__pycache__" && !x.startsWith("."))) {
    const hosts = [...read(`web/${f}`).matchAll(/\b(?:https?|wss?):\/\/([\w.-]+)/g)].map((m) => m[1]);
    for (const host of hosts) assert.ok(approved.includes(host), `${f} contacts ${host}`);
  }
  const { dependencies, devDependencies } = JSON.parse(read("package.json"));
  assert.ok(!dependencies && !devDependencies, "no outside code is used");
});

// ---------- the AI connection, against a stand-in for Gemini ----------

const reply = (result, steps = []) => ({ status: "completed", steps: [...steps, { type: "model_output", content: [{ type: "text", text: JSON.stringify(result) }] }] });
function standIn(t, answers) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    calls.push({ url, headers: options.headers, body: options.body && JSON.parse(options.body) });
    const [status, body] = answers[Math.min(calls.length, answers.length) - 1];
    return new Response(JSON.stringify(body), { status });
  });
  return calls;
}
const personRule = { kind: "person", reason: "Needs judgment.", check: null, permission: null };

test("a busy model hands over to the next one", async (t) => {
  const calls = standIn(t, [[429, {}], [503, {}], [200, reply(personRule)]]);
  assert.deepEqual(await ask("enforce", {}, [], "k", "", 0), personRule);
  assert.deepEqual(calls.map((c) => c.body.model), MODELS.slice(0, 3));
  assert.ok(calls.every((c) => c.headers["x-goog-api-key"] === "k" && !c.url.includes("k=") && c.body.store === false));
});

test("every model is tried twice, then the person is told", async (t) => {
  const calls = standIn(t, [[429, {}]]);
  await assert.rejects(ask("enforce", {}, [], "k", "", 0), (e) => e instanceof AiError && /limit/.test(e.message));
  assert.equal(calls.length, MODELS.length * 2);
});

test("a wrong key stops at once", async (t) => {
  const calls = standIn(t, [[400, [{ error: { message: "API key not valid.", details: [{ reason: "API_KEY_INVALID" }] } }]]]);
  await assert.rejects(ask("enforce", {}, [], "k", "", 0), (e) => e.badKey);
  assert.equal(calls.length, 1);
});

test("an answer in the wrong shape is never used", async (t) => {
  standIn(t, [[200, reply({ kind: "person" })]]);
  await assert.rejects(ask("enforce", {}, [], "k", "", 0), /not usable/);
  assert.ok(!fits(SCHEMAS.enforce, { ...personRule, kind: "accepted" }));
});

test("the analysis instruction is sent word for word, with the material", () => {
  const instruction = read("api/analysis-instruction.txt");
  const r = buildRequest(MODELS[0], "analyze", { links: ["https://example.com"] }, [{ kind: "text", name: "a.md", text: "hello" }, { kind: "document", name: "b.pdf", type: "application/pdf", data: "AAAA" }], instruction, true);
  assert.ok(r.system_instruction.startsWith(instruction));
  assert.deepEqual(r.tools, [{ type: "url_context" }]);
  assert.deepEqual(r.input[2], { type: "document", data: "AAAA", mime_type: "application/pdf" });
});

test("made-up quotes and links are marked", async (t) => {
  const e = (label, where, quote) => ({ label, supports: true, text: "t", where, quote });
  const result = { outcome: "o", outcome_question: null, results: [analysis({ evidence: [e("PROJECT", "notes", "Reply within TWO days"), e("PROJECT", "notes", "never said"), e("SOURCE", "https://a.com/x/", ""), e("SOURCE", "https://fake.com", ""), e("GUESS", "", "")] })] };
  standIn(t, [[200, reply(result, [{ type: "url_context_result", result: [{ status: "success", url: "https://a.com/x" }, { status: "error", url: "https://fake.com" }] }])]]);
  const out = await ask("analyze", {}, [{ kind: "text", name: "notes", text: "We reply within two\ndays." }], "k", "", 0);
  assert.deepEqual(out.results[0].evidence.map((x) => x.confirmed), ["yes", "no", "yes", "no", "guess"]);
});

test("a busy Gemini is retried until it answers", async (t) => {
  const busy = [503, { error: { message: "The model is overloaded." } }];
  const calls = standIn(t, [...Array(MODELS.length * 3).fill(busy), [200, reply(personRule)]]);
  assert.deepEqual(await ask("enforce", {}, [], "k", "", 0), personRule);
  assert.equal(calls.length, MODELS.length * 3 + 1);
});

test("only pages Gemini opened, or the person gave, become links", async (t) => {
  const e = (where) => ({ label: "SOURCE", supports: true, text: "t", where, quote: "" });
  const result = { outcome: "o", outcome_question: null, results: [analysis({ evidence: ["https://opened.com/x", "https://made-up.com", "https://given.com", "javascript:alert(1)"].map(e) })] };
  standIn(t, [[200, reply(result, [{ type: "url_context_result", result: [{ status: "success", url: "https://opened.com/x" }] }])]]);
  const out = await ask("analyze", {}, [], "k", "", 0);
  const { sources } = core.bibliography(out.results[0], ["https://given.com"]);
  assert.deepEqual(sources.map((s) => s.url), ["https://opened.com/x", "", "https://given.com", ""]);
});

// Just enough of a browser page to run the real app and press its buttons.
class Fake {
  constructor(tag = "") { Object.assign(this, { tag, children: [], attributes: {}, events: {}, value: "", disabled: false, hidden: false }); }
  get id() { return this.attributes.id; }
  get textContent() { return this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join(""); }
  set textContent(text) { this.children = [text]; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  addEventListener(name, run) { this.events[name] = run; }
  append(...nodes) { for (const n of nodes) { if (n instanceof Fake) n.parent = this; this.children.push(n instanceof Fake ? n : String(n)); } }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  replaceWith(node) { node.parent = this.parent; this.parent.children[this.parent.children.indexOf(this)] = node; }
  all(fits) { return this.children.flatMap((c) => (c instanceof Fake ? [...(fits(c) ? [c] : []), ...c.all(fits)] : [])); }
  querySelectorAll(selector) { const tag = /^\w+$/.test(selector) ? selector : null; return this.all((n) => n.tag === tag); }
  querySelector(selector) { return this.querySelectorAll(selector.split(" ").at(-1))[0] ?? null; }
  getElementById(id) { return this.all((n) => n.id === id)[0] ?? null; }
  createElement(tag) { return new Fake(tag); }
  focus() {}
  scrollIntoView() {}
}

test("a thrown-away reply is listed for the person to read", async (t) => {
  const page = new Fake(), app = new Fake("div");
  app.setAttribute("id", "app");
  page.append(app);
  t.mock.method(globalThis, "setInterval", () => {});
  const fakes = { document: page, window: new Fake(), localStorage: { getItem: () => "k", setItem() {}, removeItem() {} } };
  for (const [name, value] of Object.entries(fakes)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  t.after(() => { for (const name of Object.keys(fakes)) delete globalThis[name]; });
  standIn(t, [[200, {}], [200, {}], [200, {}], [200, {}], [200, reply({ outcome: "BAD REPLY" })], [200, reply({ outcome: "o", question: null, rules: [], topics: [], done: true })]]);

  await import("../web/app.js");
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
  await settle();
  page.getElementById("outcome").events.input({ target: { value: "Done" } });
  page.getElementById("continue").events.click();
  await settle();
  const list = page.getElementById("thrownAway");
  assert.ok(list?.textContent.includes("BAD REPLY"), "the reply can be read");
  assert.ok(list.textContent.includes(MODELS[0]), "with the model that wrote it");
});

// ---------- checks and the downloaded files ----------

test("a check that gets an example wrong is refused", () => {
  const problem = (over) => core.enforcementProblem({ kind: "check", check: check(over) });
  assert.equal(problem({}), "");
  assert.match(problem({ fail_example: "<p>fine</p>" }), /allows the bad/);
  assert.match(problem({ pass_example: "<p>guarantee</p>" }), /refuses the good/);
  assert.match(problem({ type: "must_not_match", values: ["(a+)+$"] }), /forever/);
  assert.match(problem({ type: "must_not_match", values: ["(?<=a)b"] }), /not supported/);
  assert.match(problem({ files: [] }), /which files/);
  assert.match(problem({ type: "max_words" }), /no number/);
});

// Two unrelated projects: a web page, and contracts written as text files.
const PROJECTS = {
  "patient web page": [
    ["Never promise results", check()],
    ["Only our two colors", check({ type: "only_allowed", values: ["#[0-9a-f]{6}", "#0057b8", "#ffffff"], look_in: "everything", pass_example: '<p style="color:#0057B8">x</p>', fail_example: '<p style="color:#ff0000">x</p>' })],
    ["At most five words", check({ type: "max_words", values: [], number: 5, pass_example: "<p>One two &amp; three</p>", fail_example: "<p>one two three four five six</p>" })],
  ],
  "supplier contracts": [
    ["Every contract names the governing law", check({ type: "must_contain", values: ["governing law"], files: ["contracts/**/*.md"], look_in: "everything", pass_example: "Governing\nLaw: Arizona", fail_example: "Payment is due." })],
    ["One signature block", check({ type: "max_count", values: ["^signed:"], number: 1, files: ["*.md"], look_in: "everything", pass_example: "Signed: A", fail_example: "Signed: A\nSigned: B" })],
    ["States a date", check({ type: "must_match", values: ["\\b20\\d\\d-\\d\\d-\\d\\d\\b"], files: ["contracts/*.md"], look_in: "everything", pass_example: "2026-01-31", fail_example: "soon" })],
    ["No blanks left", check({ type: "must_not_match", values: ["\\[(tbd|name)\\]"], files: ["*.md"], look_in: "everything", pass_example: "Acme", fail_example: "[TBD]" })],
    ["Say enough", check({ type: "min_words", values: [], number: 2, files: ["contracts/*.md"], look_in: "everything", pass_example: "two words", fail_example: "one -" })],
  ],
};

function kit(rules) {
  const s = core.newState();
  Object.assign(s, { outcome: "A patient can act on it", name: "My project" });
  for (const [text, c] of rules) {
    const r = core.propose(s, text, "");
    core.acceptRule(s, r.id);
    core.attachEnforcement(s, r.id, r.text, { kind: "check", reason: "", check: c, permission: null });
    assert.equal(core.enforcementProblem(r.enforcement), "", text);
    core.decideEnforcement(s, r.id, true);
  }
  const p = core.propose(s, "Ask before sending", "");
  core.acceptRule(s, p.id);
  core.attachEnforcement(s, p.id, p.text, { kind: "permission", reason: "", check: null, permission: { mode: "ask", tools: ["Bash(git push *)"] } });
  core.decideEnforcement(s, p.id, true);
  return { s, files: core.makeFiles(s, programs) };
}

async function install(files, project) {
  const box = mkdtempSync(join(tmpdir(), "kit-"));
  writeFileSync(join(box, "k.zip"), Buffer.from(await core.zip("k", files).arrayBuffer()));
  execFileSync("python3", ["-m", "zipfile", "-e", join(box, "k.zip"), box]);
  return spawnSync("python3", [join(box, "k", "install.py"), project], { encoding: "utf8" });
}
const hook = (project, event) => spawnSync("sh", ["-c", JSON.parse(readFileSync(join(project, ".claude/settings.json"))).hooks.Stop.at(-1).hooks[0].command], { encoding: "utf8", input: JSON.stringify(event), env: { ...process.env, CLAUDE_PROJECT_DIR: project } });

for (const [name, rules] of Object.entries(PROJECTS)) {
  test(`the downloaded files enforce the rules: ${name}`, async () => {
    const project = mkdtempSync(join(tmpdir(), "project-")), { files } = kit(rules);
    const run = await install(files, project);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /Every check passed/);
    const late = ["must_contain", "must_match", "min_words"];
    for (const [i, [text, c]] of rules.entries()) {
      const folder = c.files[0].startsWith("contracts") ? "contracts/" : "", file = `${folder}f${i}${c.files[0].endsWith("html") ? ".html" : ".md"}`;
      const save = (content) => hook(project, { hook_event_name: "PreToolUse", tool_name: "Write", tool_input: { file_path: join(project, file), content } });
      const refused = save(c.fail_example);
      assert.equal(refused.status, late.includes(c.type) ? 0 : 2, text);
      if (refused.status) assert.ok(refused.stderr.includes(text));
      mkdirSync(join(project, folder), { recursive: true });
      writeFileSync(join(project, file), c.fail_example);
      const stop = hook(project, { hook_event_name: "Stop", session_id: "t" });
      assert.equal(stop.status, 2, text);
      assert.ok(stop.stderr.includes(text));
      writeFileSync(join(project, file), "");
      execFileSync("rm", [join(project, file)]);
    }
    assert.equal(hook(project, { hook_event_name: "Stop", session_id: "t" }).status, 0);
  });
}

test("the working AI cannot change its rules, and a broken checker blocks", async () => {
  const project = mkdtempSync(join(tmpdir(), "project-"));
  await install(kit(PROJECTS["patient web page"]).files, project);
  const tool = (tool_name, tool_input) => hook(project, { hook_event_name: "PreToolUse", tool_name, tool_input }).status;
  assert.equal(tool("Write", { file_path: join(project, ".claude/checks/rules.json"), content: "{}" }), 2);
  assert.equal(tool("Edit", { file_path: ".claude/settings.json", old_string: "a", new_string: "b" }), 2);
  assert.equal(tool("Bash", { command: "echo > .claude/checks/rules.json" }), 2);
  assert.equal(tool("Bash", { command: "ls" }), 0);
  writeFileSync(join(project, ".claude/checks/rules.json"), "not json");
  assert.equal(tool("Write", { file_path: join(project, "a.html"), content: "x" }), 2);
});

test("installing keeps what was there and replaces the older version", async () => {
  const project = mkdtempSync(join(tmpdir(), "project-"));
  mkdirSync(join(project, ".claude"));
  writeFileSync(join(project, "CLAUDE.md"), "My own notes\n");
  writeFileSync(join(project, "old.html"), "<p>We guarantee it</p>");
  writeFileSync(join(project, ".claude/settings.json"), JSON.stringify({ model: "x", hooks: { Stop: [{ hooks: [{ type: "command", command: "mine" }] }] }, permissions: { deny: ["Read(./x)"] } }));
  const { s, files } = kit(PROJECTS["patient web page"]);
  assert.match((await install(files, project)).stdout, /old\.html contains "guarantee"/);
  assert.equal(hook(project, { hook_event_name: "Stop", session_id: "u" }).status, 0, "old problems are not blamed on the AI");
  for (const r of s.rules) if (r.text === "Ask before sending") core.deleteRule(s, r.id);
  await install(core.makeFiles(s, programs), project);
  const settings = JSON.parse(readFileSync(join(project, ".claude/settings.json"))), notes = readFileSync(join(project, "CLAUDE.md"), "utf8");
  assert.deepEqual(settings.permissions, { deny: ["Read(./x)", ...core.BASELINE_DENY_TOOLS] });
  assert.equal(settings.model, "x");
  assert.deepEqual(settings.hooks.Stop.length, 2);
  assert.ok(notes.startsWith("My own notes") && notes.match(/harness:start/g).length === 1 && !notes.includes("Ask before sending"));
});

test("onboarding copy, author credits, and LICENSE in ZIP", async () => {
  const html = read("web/index.html");
  assert.ok(html.includes("What you enter"), "explains what you enter");
  assert.ok(html.includes("What you get"), "explains what you get");
  assert.ok(html.includes("Ken Huang") && html.includes("Chris Hughes") && html.includes("Rob van der Veer"), "credits original authors");
  assert.ok(html.includes("Apache-2.0") && html.includes("/LICENSE"), "shows Apache-2.0 license link");

  const s = core.newState();
  s.name = "My App";
  s.outcome = "All tests pass.";
  const r = core.propose(s, "No secrets in code", "You wrote it");
  core.acceptRule(s, r.id);
  const files = core.makeFiles(s, { ...programs, LICENSE: read("LICENSE") });
  assert.ok("LICENSE" in files && files.LICENSE.includes("Apache License"), "LICENSE included in generated files");
  const blob = core.zip(core.slug(s.name), files);
  const zipText = await blob.text();
  assert.ok(zipText.includes("my-app-harness/LICENSE"), "LICENSE included in download ZIP");
});

test("multi-provider AI proxy works for OpenAI, Anthropic, and xAI", async (t) => {
  assert.deepEqual(Object.keys(PROVIDERS).sort(), ["anthropic", "gemini", "openai", "xai"]);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options = {}) => {
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url, body });
    const fake = {
      outcome: "Done",
      question: { topic: "intent", text: "Which files?", why: "Sets globs", examples: ["src/**"] },
      rules: [{ text: "No console.log in production files", from: "answer" }],
      topics: [{ topic: "intent", status: "covered" }],
      done: false,
    };
    return new Response(JSON.stringify({ ok: true, provider: body.provider, model: body.model, text: JSON.stringify(fake) }), { status: 200 });
  });
  for (const p of ["openai", "anthropic", "xai"]) {
    await testKey("test-key-" + p, p);
    const out = await ask("next", { outcome: "Ship clean app", what_the_ai_makes: "TSX", links: [], answers: [], rules: [] }, [], "test-key-" + p, "inst", 1, () => {}, p);
    assert.equal(out.rules[0].text, "No console.log in production files");
  }
  assert.ok(calls.every((c) => c.url === "/api/ai"), "non-Gemini providers go through stateless /api/ai proxy");
});

test("keyless manual check creation and rules.json save/import with metadata", () => {
  const s = core.newState();
  s.outcome = "All pages have alt text";
  s.meta = { version: "2.1.0", owner: "Design Ops", approver: "Christopher Kenreigh" };
  const r = core.propose(s, "No raw guarantees", "You wrote it");
  core.acceptRule(s, r.id);

  // Bad manual check is rejected
  const badErr = core.setManualEnforcement(s, r.id, {
    kind: "check", reason: "manual", permission: null,
    check: { type: "must_not_contain", files: ["*.html"], values: ["guarantee"], number: null, look_in: "visible_text", pass_example: "<p>We guarantee it</p>", fail_example: "<p>No</p>" },
  });
  assert.ok(badErr.length > 0);

  // Valid manual check is approved without any AI key
  const okErr = core.setManualEnforcement(s, r.id, {
    kind: "check", reason: "manual", permission: null,
    check: { type: "must_not_contain", files: ["*.html"], values: ["guarantee"], number: null, look_in: "visible_text", pass_example: "<p>We aim to help</p>", fail_example: "<p>We guarantee it</p>" },
  });
  assert.equal(okErr, "");
  assert.equal(r.enforcement.approved, true);

  const exported = core.exportRulesJson(s);
  const parsed = JSON.parse(exported);
  assert.equal(parsed.version, "2.1.0");
  assert.equal(parsed.owner, "Design Ops");
  assert.equal(parsed.approver, "Christopher Kenreigh");
  assert.equal(parsed.rules[0].enforced_by, "check");

  const s2 = core.newState();
  const res = core.importRulesJson(s2, exported);
  assert.equal(res.ok, true);
  assert.equal(res.count, 1);
  assert.equal(s2.meta.version, "2.1.0");
  assert.equal(s2.meta.owner, "Design Ops");
  assert.equal(s2.meta.approver, "Christopher Kenreigh");
  assert.equal(s2.rules[0].enforcement.approved, true);
});

test("shared check parity cases match Python checker", () => {
  const cases = JSON.parse(read("tests/shared_check_cases.json"));
  for (const c of cases) {
    assert.ok(c.check.files.some((p) => core.fileMatches(p, c.file)), `glob mismatch on ${c.name}`);
    const problems = core.runCheck(c.check, c.file, c.text);
    if (c.expectPass) assert.deepEqual(problems, [], `expected pass for ${c.name}`);
    else assert.ok(problems.length > 0, `expected fail for ${c.name}`);
  }
});

test("project folder summary and pre-download real-file rule testing", () => {
  const s = core.newState();
  s.outcome = "Images have alt text and CSV has required columns";
  s.projectFiles = [
    { path: "app/page.tsx", size: 80, text: '<Image src="/a.png" width={10} height={10} />' },
    { path: "data/metrics.csv", size: 40, text: "date,region,revenue\n2026-12-30,west,10\n" },
  ];
  const summary = core.summarizeProjectFiles(s.projectFiles);
  assert.equal(summary.file_count, 2);
  assert.equal(summary.extensions[".tsx"], 1);

  const r1 = core.propose(s, "Every image must have alt text", "manual");
  core.acceptRule(s, r1.id);
  const err = core.setManualEnforcement(s, r1.id, {
    kind: "check", reason: "manual", permission: null,
    check: {
      type: "img_alt_required", files: ["*.{tsx,jsx,html}"], values: [], number: null, look_in: "whole_file",
      pass_example: '<Image src="/a.png" alt="ok" />', fail_example: '<Image src="/a.png" />',
    },
  });
  assert.equal(err, "");
  const report = core.testRulesAgainstFiles(s);
  assert.equal(report.checkedFiles, 1);
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].file, "app/page.tsx");
});

test("Batch 4: protective baseline, enforcement summary, CI workflow, Codex/Cursor adapters, and mixable starter packs", () => {
  const s = core.newState();
  s.name = "Multi Pack App";
  s.outcome = "Ship safe app and docs";
  // Blank start has 0 rules
  assert.equal(s.rules.length, 0);
  // Mix two starter packs without duplicates
  const n1 = core.applyStarterPack(s, "webapp");
  const n2 = core.applyStarterPack(s, "content");
  const nDup = core.applyStarterPack(s, "webapp");
  assert.ok(n1 >= 2 && n2 >= 2 && nDup === 0);

  const files = core.makeFiles(s, { ...programs, LICENSE: read("LICENSE") });
  const settings = JSON.parse(files["settings.json"]);
  assert.ok(settings.hooks.PreToolUse[0].matcher.includes("MultiEdit"));
  assert.ok(settings.hooks.PreToolUse[0].matcher.includes("NotebookEdit"));
  assert.ok(settings.permissions.deny.includes("Edit(.claude/**)"));
  assert.ok(settings.permissions.deny.includes("Read(.env)"));
  assert.ok(files[".github/workflows/harness-check.yml"].includes("check_rules.py --all"));
  assert.ok(files[".cursor/rules/harness.mdc"].includes("Instruction-Only"));
  assert.ok(files["CODEX.md"].includes("Instruction-Only"));
  assert.ok(files["AGENTS.md"].includes("Prevented before it happens"));
  assert.ok(files["AGENTS.md"].includes("Detected before finishing & in CI"));
  assert.ok(files["AGENTS.md"].includes("Left to people"));
});

test("Gemini multi-key rotation: order, cooling (503), exhausted (429), invalid (400/401/403), model fallback, and all-exhausted messaging", async (t) => {
  let fakeNow = Date.UTC(2026, 11, 31, 18, 0, 0); // 10:00 AM PT
  const pool = createKeyPool(["key-primary-1111", "key-second-2222", "key-third-3333"], { now: () => fakeNow });

  assert.equal(maskKey("key-primary-1111"), "••••1111");
  assert.deepEqual(pool.getKeys().map((k) => k.masked), ["••••1111", "••••2222", "••••3333"]);

  // Reorder: move second key up to primary, then back down
  pool.moveKey(1, -1);
  assert.deepEqual(pool.rawKeys(), ["key-second-2222", "key-primary-1111", "key-third-3333"]);
  pool.moveKey(0, 1);
  assert.deepEqual(pool.rawKeys(), ["key-primary-1111", "key-second-2222", "key-third-3333"]);

  // Case 1: Primary key returns 401 (invalid) -> marked invalid immediately & dropped; second key succeeds
  const calls1 = standIn(t, [
    [401, { error: { message: "API key not valid." } }],
    [200, reply(personRule)],
  ]);
  const r1 = await ask("enforce", {}, [], pool, "", 0);
  assert.deepEqual(r1, personRule);
  assert.deepEqual(calls1.map((c) => c.headers["x-goog-api-key"]), ["key-primary-1111", "key-second-2222"]);
  assert.equal(pool.getKeys()[0].status, "invalid");
  assert.equal(pool.getKeys()[1].status, "ready");

  // Case 2: Second key returns 503 on all models -> tries faster models first, then marks key Cooling (60s) and rotates to third key
  const calls2 = standIn(t, [
    ...Array(MODELS.length).fill([503, { error: { message: "Overloaded" } }]),
    [200, reply(personRule)],
  ]);
  const r2 = await ask("enforce", {}, [], pool, "", 0);
  assert.deepEqual(r2, personRule);
  assert.deepEqual(calls2.slice(0, MODELS.length).map((c) => c.body.model), MODELS, "tries all models in order on key 2 before rotating");
  assert.equal(calls2[MODELS.length].headers["x-goog-api-key"], "key-third-3333");
  assert.equal(pool.getKeys()[1].status, "cooling");
  assert.equal(pool.getKeys()[1].until, fakeNow + 60_000);

  // Case 3: Third key returns 429 on all models -> marks key Exhausted until midnight PT; all keys now unavailable
  standIn(t, Array(MODELS.length).fill([429, { error: { message: "Quota exceeded per day" } }]));
  await assert.rejects(ask("enforce", {}, [], pool, "", 0), (e) => e instanceof AiError && /cooling down/i.test(e.message));
  assert.equal(pool.getKeys()[2].status, "exhausted");
  assert.equal(pool.getKeys()[2].until, nextMidnightPT(fakeNow));

  // After 61s, second key recovers from Cooling back to Ready
  fakeNow += 61_000;
  assert.equal(pool.getKeys()[1].status, "ready");
  assert.equal(pool.getKeys()[2].status, "exhausted");

  // Exhaust second key too -> all-exhausted error mentions daily quota & midnight Pacific
  standIn(t, Array(MODELS.length).fill([429, { error: { message: "Quota exceeded" } }]));
  await assert.rejects(ask("enforce", {}, [], pool, "", 0), (e) => e instanceof AiError && /daily quota/i.test(e.message) && /midnight Pacific/i.test(e.message));

  // After midnight PT, exhausted keys reset to Ready
  fakeNow = nextMidnightPT(fakeNow) + 1000;
  assert.equal(pool.getKeys()[1].status, "ready");
  assert.equal(pool.getKeys()[2].status, "ready");
  assert.equal(pool.getKeys()[0].status, "invalid", "invalid key stays invalid");
});

test("MODELS order puts fast/free models before gemini-helium and SCHEMAS.enforce supports scope & case_sensitive", () => {
  assert.notEqual(MODELS[0], "gemini-helium");
  assert.equal(MODELS.at(-1), "gemini-helium");
  const validWithNewFields = {
    kind: "check",
    reason: "Keep H1 short and preserve brand casing.",
    check: {
      type: "must_contain_all",
      values: ["Next.js", "React"],
      number: null,
      files: ["*.{tsx,md}"],
      look_in: "everything",
      scope: "first_heading",
      case_sensitive: true,
      pass_example: "# Next.js and React",
      fail_example: "# next.js only",
    },
    permission: null,
  };
  assert.ok(fits(SCHEMAS.enforce, validWithNewFields));
});

test("summarizeProjectFiles returns full path tree and prioritizes config, prompt, server, and data files", () => {
  const files = [];
  for (let i = 0; i < 95; i++) {
    files.push({ path: `assets/item-${String(i).padStart(3, "0")}.txt`, text: "filler" });
  }
  files.push(
    { path: "package-lock.json", text: "{}" },
    { path: "package.json", text: '{"name":"demo"}' },
    { path: "src/lib/full-rewrite-prompt.txt", text: "Never fabricate resume facts." },
    { path: "api/chat.ts", text: "export default function handler() {}" },
    { path: "data/master.json", text: '{"projects":[]}' },
  );
  const summary = core.summarizeProjectFiles(files);
  assert.equal(summary.paths.length, 100, "full path tree is preserved without 80-file truncation");
  const samplePaths = summary.samples.map((s) => s.path);
  assert.ok(samplePaths.includes("package.json"));
  assert.ok(samplePaths.includes("src/lib/full-rewrite-prompt.txt"));
  assert.ok(samplePaths.includes("api/chat.ts"));
  assert.ok(samplePaths.includes("data/master.json"));
  assert.ok(!samplePaths.includes("package-lock.json"));
});

test("browser checker aligns per-file occurrence granularity with Python checker", () => {
  const s = core.newState();
  s.outcome = "Images have alt text";
  s.projectFiles = [
    { path: "scripts/install-page.html", size: 120, text: '<img src="a.png" alt=""><img src="b.png" alt=""><img src="c.png" alt="">' },
  ];
  const r = core.propose(s, "Every image must have alt text", "manual");
  core.acceptRule(s, r.id);
  core.setManualEnforcement(s, r.id, {
    kind: "check",
    reason: "img alt",
    permission: null,
    check: {
      type: "img_alt_required", files: ["*.html"], values: [], number: null, look_in: "whole_file",
      pass_example: '<img src="a.png" alt="ok">', fail_example: '<img src="a.png" alt="">',
    },
  });
  const report = core.testRulesAgainstFiles(s);
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].problem, "<img> tag has empty alt text (3 occurrences)");
});

test("hidden file inputs can never cover or intercept clicks on nearby buttons", async () => {
  const { readFile } = await import("node:fs/promises");
  const css = await readFile(new URL("../web/app.css", import.meta.url), "utf8");
  const rule = css.match(/\.hidden\s*\{([^}]*)\}/)?.[1] ?? "";
  for (const needed of ["pointer-events: none", "overflow: hidden", "clip-path: inset(50%)", "width: 1px", "height: 1px"]) {
    assert.ok(rule.includes(needed), `.hidden must include ${needed}`);
  }
});
