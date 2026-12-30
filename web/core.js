// The wizard's logic, with no page in it, so tests can run all of it.
// Only the functions under "decisions" change what is accepted, and only the
// person's buttons call them. Nothing the AI returns can.

export const TOPICS = {
  intent: "The job and its limits", evidence: "What good work looks like", context: "Sources to trust",
  autonomy: "What needs your OK", identity: "Accounts and access", data: "Private information",
  memory: "What to remember", steering: "Stopping and undoing", scale: "Several AIs at once", control: "Who changes the rules",
};

export const newState = () => ({
  step: 0, outcome: "", work: "", links: "", name: "", material: [], answers: [], question: null, answer: "",
  topics: [], done: false, outcomeQuestion: "", outcomeReply: "", newRule: "", rules: [], nextId: 1,
  meta: { version: "1.0.0", owner: "", approver: "" },
});

const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const same = (a, b) => oneLine(a).toLowerCase() === oneLine(b).toLowerCase();
const find = (state, id) => state.rules.find((r) => r.id === id);

// ---------- proposals (the AI's side) ----------

export function propose(state, text, from) {
  text = oneLine(text);
  if (!text || state.rules.some((r) => same(r.text, text) || same(r.original, text))) return null;
  const rule = { id: "r" + state.nextId++, text, original: "", from: oneLine(from), status: "draft", analysis: null, analysisState: "waiting", concern: "", enforcement: null, enforcementState: "", replies: [] };
  state.rules.push(rule);
  return rule;
}

// Kept only if the rule still says what was analyzed.
export function attachAnalysis(state, id, text, analysis) {
  const rule = find(state, id);
  if (!rule || rule.text !== text || rule.status !== "draft") return false;
  rule.analysis = analysis;
  rule.analysisState = analysis ? "done" : "failed";
  rule.replies = [];
  return true;
}

// The proof behind an analysis, as numbered points and a source list. A web
// address becomes a live link only if Google opened it or the person gave it.
export function bibliography(analysis, links = []) {
  const sources = [], points = analysis.evidence.map((e) => {
    if (e.label === "GUESS") return { ...e, number: null };
    const where = e.where.trim(), web = /^https?:\/\/\S+$/i.test(where);
    let n = sources.findIndex((s) => s.where === where && s.quote === e.quote && s.confirmed === e.confirmed);
    if (n < 0) n = sources.push({ where, quote: e.quote, confirmed: e.confirmed, web, url: web && (e.confirmed === "yes" || links.includes(where)) ? where : "" }) - 1;
    return { ...e, number: n + 1 };
  });
  return { points, sources };
}

export function attachEnforcement(state, id, text, result) {
  const rule = find(state, id);
  if (!rule || rule.text !== text || rule.status !== "accepted") return false;
  rule.enforcement = result ? { ...result, approved: false } : null;
  rule.enforcementState = result ? "done" : "failed";
  return true;
}

// ---------- decisions (the person's side) ----------

export function acceptRule(state, id, useSuggestion = false) {
  const rule = find(state, id), s = rule.analysis?.suggestion;
  if (useSuggestion && s?.decision === "CHANGE" && s.text.trim()) {
    rule.original = rule.text;
    rule.text = oneLine(s.text);
    rule.concern = "";
  } else {
    rule.concern = rule.analysis && (s?.decision === "CHANGE" || rule.analysis.verdict === "NO") ? oneLine(rule.analysis.verdict_reason) : "";
  }
  rule.status = "accepted";
  rule.enforcement = null;
  rule.enforcementState = "waiting";
}

export function editRule(state, id, text) {
  const rule = find(state, id);
  text = oneLine(text);
  if (!text || text === rule.text) return false;
  Object.assign(rule, { text, original: "", status: "draft", analysis: null, analysisState: "waiting", concern: "", enforcement: null, enforcementState: "", replies: [] });
  return true;
}

export function deleteRule(state, id) {
  Object.assign(find(state, id), { status: "deleted", enforcement: null, enforcementState: "" });
}

export function restoreRule(state, id) {
  const rule = find(state, id);
  rule.status = "draft";
  if (rule.analysisState !== "done") rule.analysisState = "waiting";
}

export function decideEnforcement(state, id, use) {
  const rule = find(state, id);
  if (!use) rule.enforcement = { kind: "person", reason: "You chose to judge this yourself.", check: null, permission: null, approved: true };
  else if (rule.enforcement && !enforcementProblem(rule.enforcement)) rule.enforcement.approved = true;
}

// ---------- running a check (check_rules.py does the same in Python) ----------

export function patternProblem(p) {
  if (p.length > 200) return "The pattern is too long.";
  if (/\(\?(?![:=!])|\\[pPkKzZANGQE1-9]|\[\^?\]/.test(p)) return "The pattern uses a feature that is not supported.";
  if (/[+*}]\)[+*{]|\([^()]*[+*][^()]*\)[+*{]/.test(p)) return "The pattern could run forever.";
  try { new RegExp(p, "gim"); } catch { return "The pattern is not valid."; }
  return "";
}

export function visibleText(name, text) {
  if (!/\.html?$/i.test(name)) return text;
  return text.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, " ").replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}

export function runCheck(check, name, text) {
  const body = check.look_in === "visible_text" ? visibleText(name, text) : text;
  const flat = (s) => s.toLowerCase().replace(/\s+/g, " ");
  const has = (v) => flat(body).includes(flat(v));
  const found = () => [...body.matchAll(new RegExp(check.values[0], "gim"))].map((m) => m[1] ?? m[0]);
  const words = () => body.split(/\s+/).filter((w) => /[^\s!-/:-@[-`{-~]/.test(w)).length;
  switch (check.type) {
    case "must_contain": return check.values.some(has) ? [] : [`does not contain ${check.values.map((v) => `"${v}"`).join(" or ")}`];
    case "must_not_contain": return check.values.filter(has).map((v) => `contains "${v}"`);
    case "must_match": return found().length ? [] : ["is missing something required"];
    case "must_not_match": return found().map((v) => `contains "${v.slice(0, 80)}"`);
    case "max_count": return found().length > check.number ? [`has more than ${check.number}`] : [];
    case "only_allowed": {
      const allowed = check.values.slice(1).map((v) => v.toLowerCase());
      return found().filter((v) => !allowed.includes(v.toLowerCase())).map((v) => `contains "${v.slice(0, 80)}", which is not allowed`);
    }
    case "max_words": return words() > check.number ? [`has more than ${check.number} words`] : [];
    case "min_words": return words() < check.number ? [`has fewer than ${check.number} words`] : [];
  }
  throw new Error("Unknown check type");
}

const exampleName = (check) => (check.files.some((f) => /\.html?$/i.test(f)) ? "example.html" : "example.txt");

// Empty when the check allows its good example and refuses its bad one.
export function enforcementProblem(e) {
  if (e.kind === "person") return "";
  if (e.kind === "permission") {
    const tools = e.permission?.tools ?? [];
    return tools.length && tools.every((t) => /^[A-Za-z_][\w-]*(\([^\n]+\))?$/.test(t)) ? "" : "The block is not written in a form the agent can use.";
  }
  const c = e.check;
  if (!c || !c.files.some((f) => f.trim())) return "The check does not say which files it is for.";
  if (/words|count/.test(c.type)) {
    if (!(c.number >= 0) || c.number === null) return "The check has no number.";
  }
  if (!/words/.test(c.type) && (!c.values.length || c.values.some((v) => !v.trim()))) return "The check has nothing to look for.";
  if (/match|count|only_allowed/.test(c.type) && patternProblem(c.values[0])) return patternProblem(c.values[0]);
  if (runCheck(c, exampleName(c), c.pass_example).length) return "It refuses the good example.";
  if (!runCheck(c, exampleName(c), c.fail_example).length) return "It allows the bad example.";
  return "";
}


export function setManualEnforcement(state, id, enforcement) {
  const rule = find(state, id);
  if (!rule || rule.status !== "accepted") return "Rule must be accepted first.";
  const problem = enforcementProblem(enforcement);
  if (problem) return problem;
  rule.enforcement = { ...enforcement, approved: true };
  rule.enforcementState = "done";
  return "";
}

export function exportRulesJson(state) {
  return makeFiles(state)["rules.json"];
}

export function importRulesJson(state, text) {
  let parsed;
  try {
    parsed = JSON.parse(String(text ?? ""));
  } catch {
    return { ok: false, error: "File is not valid JSON." };
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.rules)) {
    return { ok: false, error: "JSON must contain a rules array." };
  }
  if (typeof parsed.outcome === "string" && parsed.outcome.trim()) {
    state.outcome = oneLine(parsed.outcome);
  }
  state.meta = {
    version: oneLine(parsed.version || state.meta?.version || "1.0.0") || "1.0.0",
    owner: oneLine(parsed.owner ?? state.meta?.owner ?? ""),
    approver: oneLine(parsed.approver ?? state.meta?.approver ?? ""),
  };
  let imported = 0;
  for (const item of parsed.rules) {
    const ruleText = oneLine(item?.rule ?? item?.text ?? "");
    if (!ruleText) continue;
    const existing = state.rules.find((r) => same(r.text, ruleText));
    const target = existing || propose(state, ruleText, "Imported from rules.json");
    if (!target) continue;
    target.status = "accepted";
    target.concern = oneLine(item.concern ?? "");
    target.analysisState = "done";
    if (item.check && typeof item.check === "object") {
      const e = { kind: "check", reason: "Imported check", check: item.check, permission: null, approved: true };
      target.enforcement = { ...e, approved: !enforcementProblem(e) };
      target.enforcementState = "done";
    } else if (item.permission && typeof item.permission === "object") {
      const e = { kind: "permission", reason: "Imported permission", check: null, permission: item.permission, approved: true };
      target.enforcement = { ...e, approved: !enforcementProblem(e) };
      target.enforcementState = "done";
    } else {
      target.enforcement = { kind: "person", reason: "Judged by a person", check: null, permission: null, approved: false };
      target.enforcementState = "done";
    }
    imported++;
  }
  return { ok: true, count: imported };
}

// ---------- the files ----------

export const slug = (name) => (name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project") + "-harness";

export function makeFiles(state, programs = {}) {
  const rules = state.rules.filter((r) => r.status === "accepted").map((r) => {
    const e = r.enforcement?.approved && !enforcementProblem(r.enforcement) ? r.enforcement : { kind: "person" };
    return {
      id: r.id, rule: r.text, enforced_by: e.kind,
      ...(r.concern ? { concern: r.concern } : {}),
      ...(e.kind === "check" ? { check: e.check } : {}),
      ...(e.kind === "permission" ? { permission: e.permission } : {}),
    };
  });
  const by = (kind) => rules.filter((r) => r.enforced_by === kind);
  const md = [`# ${oneLine(state.name) || "Project"}`, "", "## Outcome", "", oneLine(state.outcome) || "Not written yet."];
  if (state.work.trim()) md.push("", "## Your job", "", oneLine(state.work));
  const section = (title, items, note) => { if (items.length) md.push("", `## ${title}`, "", ...items.map((r) => `- ${r.rule}`), ...(note ? ["", note] : [])); };
  section("Checked by a program", by("check"), "A program checks these when a file is saved and when you finish. If it refuses, fix what it lists. Do not work around it.");
  section("Blocked, or needs a person's OK", by("permission"));
  section("Judged by a person", by("person"));
  if (rules.length) md.push("", "Only a person may change these rules, the checker or its settings.");

  const hook = [{ type: "command", command: 'python3 "AGENT_FOLDER/checks/check_rules.py" || exit 2', timeout: 120 }];
  const settings = { hooks: { PreToolUse: [{ matcher: "Write|Edit|Bash", hooks: hook }], Stop: [{ hooks: hook }] } };
  for (const mode of ["deny", "ask"]) {
    const tools = [...new Set(by("permission").filter((r) => r.permission.mode === mode).flatMap((r) => r.permission.tools))];
    if (tools.length) (settings.permissions ??= {})[mode] = tools;
  }
  const dump = (v) => JSON.stringify(v, null, 2) + "\n";
  const meta = state.meta ?? { version: "1.0.0", owner: "", approver: "" };
  const rulesDoc = {
    schema_version: 2,
    version: oneLine(meta.version) || "1.0.0",
    owner: oneLine(meta.owner),
    approver: oneLine(meta.approver),
    outcome: oneLine(state.outcome),
    rules,
  };
  return { "AGENTS.md": md.join("\n") + "\n", "rules.json": dump(rulesDoc), "settings.json": dump(settings), ...programs };
}

export const installMessage = (name) =>
  `Install the harness I downloaded. Find ${slug(name)}.zip (or the unzipped ${slug(name)} folder) in my Downloads folder. ` +
  "Unzip it outside this project if needed, read install.py, then run it with python3 and this project's folder as the argument. " +
  "Do not change the harness files. When it finishes, tell me in plain words what was installed and which existing files break the rules. Do not fix those files yet.";

function crc32(bytes) {
  let crc = -1;
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ -1) >>> 0;
}

export function zip(folder, files) {
  const enc = new TextEncoder(), body = [], index = [];
  let offset = 0, indexSize = 0;
  const pack = (fields) => {
    const view = new DataView(new ArrayBuffer(fields.reduce((n, [size]) => n + size, 0)));
    let at = 0;
    for (const [size, value] of fields) { size === 2 ? view.setUint16(at, value, true) : view.setUint32(at, value, true); at += size; }
    return new Uint8Array(view.buffer);
  };
  const entries = Object.entries(files);
  for (const [name, text] of entries) {
    const path = enc.encode(`${folder}/${name}`), data = enc.encode(text);
    // flags (UTF-8 names), no compression, fixed date 2026-01-01, checksum, sizes
    const common = [[2, 20], [2, 0x800], [2, 0], [2, 0], [2, 0x5c21], [4, crc32(data)], [4, data.length], [4, data.length], [2, path.length], [2, 0]];
    const head = pack([[4, 0x04034b50], ...common]);
    const entry = pack([[4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]);
    body.push(head, path, data);
    index.push(entry, path);
    offset += head.length + path.length + data.length;
    indexSize += entry.length + path.length;
  }
  const end = pack([[4, 0x06054b50], [2, 0], [2, 0], [2, entries.length], [2, entries.length], [4, indexSize], [4, offset], [2, 0]]);
  return new Blob([...body, ...index, end], { type: "application/zip" });
}
