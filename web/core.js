// The wizard's logic, with no page in it, so tests can run all of it.
// Only the functions under "decisions" change what is accepted, and only the
// person's buttons call them. Nothing the AI returns can.

export const TOPICS = {
  intent: "The job and its limits", evidence: "What good work looks like", context: "Sources to trust",
  autonomy: "What needs your OK", identity: "Accounts and access", data: "Private information",
  memory: "What to remember", steering: "Stopping and undoing", scale: "Several AIs at once", control: "Who changes the rules",
};

export const CHECK_TYPE_LIST = [
  "must_contain", "must_contain_all", "must_not_contain",
  "must_match", "must_not_match", "max_count", "only_allowed",
  "max_words", "min_words",
  "csv_required_columns", "json_required_keys", "img_alt_required",
];

export const newState = () => ({
  step: 0, outcome: "", work: "", links: "", name: "", material: [], projectFiles: [], answers: [], question: null, answer: "",
  topics: [], done: false, outcomeQuestion: "", outcomeReply: "", newRule: "", rules: [], nextId: 1, bundledFiles: [],
  meta: { version: "1.0.0", owner: "", approver: "" },
  commandChecks: [],
});

const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const same = (a, b) => oneLine(a).toLowerCase() === oneLine(b).toLowerCase();
const find = (state, id) => state.rules.find((r) => r.id === id);

// ---------- proposals (the AI's side) ----------

export function propose(state, text, from) {
  text = oneLine(text);
  if (!text || state.rules.some((r) => same(r.text, text) || same(r.original, text))) return null;
  const rule = { id: nextRuleId(state), text, original: "", from: oneLine(from), status: "draft", analysis: null, analysisState: "waiting", concern: "", enforcement: null, enforcementState: "", replies: [] };
  state.rules.push(rule);
  return rule;
}

export function attachAnalysis(state, id, text, analysis) {
  const rule = find(state, id);
  if (!rule || rule.text !== text || rule.status !== "draft" || rule.analysisState === "skipped") return false;
  rule.analysis = analysis;
  rule.analysisState = analysis ? "done" : "failed";
  rule.replies = [];
  return true;
}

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
  if (!rule || rule.text !== text || rule.status !== "accepted" || rule.enforcement?.approved) return false;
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
  rule.edited = false;
  rule.enforcement = null;
  rule.enforcementState = "waiting";
}

export function editRule(state, id, text) {
  const rule = find(state, id);
  text = oneLine(text);
  if (!text || text === rule.text) return false;
  if (rule.status === "accepted") {
    const keepEnforcement = Boolean(rule.enforcement?.approved);
    Object.assign(rule, {
      text,
      original: "",
      edited: true,
      ...(keepEnforcement ? {} : { enforcement: null, enforcementState: "waiting" }),
    });
    return true;
  }
  Object.assign(rule, { text, original: "", edited: false, status: "draft", analysis: null, analysisState: "waiting", concern: "", enforcement: null, enforcementState: "", replies: [] });
  return true;
}

export function deleteRule(state, id) {
  const rule = find(state, id);
  if (rule) Object.assign(rule, { status: "deleted", enforcement: null, enforcementState: "" });
}

export function restoreRule(state, id) {
  const rule = find(state, id);
  if (rule) Object.assign(rule, { status: "draft", analysis: null, analysisState: "waiting", concern: "", enforcement: null, enforcementState: "", replies: [] });
}

export function decideEnforcement(state, id, approve) {
  const rule = find(state, id);
  if (!rule?.enforcement) return false;
  if (approve && enforcementProblem(rule.enforcement)) return false;
  rule.enforcement.approved = Boolean(approve);
  return true;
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

// Rule ids: imported ids (A1, A5.2, E20) are kept; new rules get the next free rN.
function nextRuleId(state) {
  const used = new Set(state.rules.map((r) => r.id));
  let id;
  do { id = "r" + state.nextId++; } while (used.has(id));
  return id;
}

const TIER_LABELS = { blocked: "Blocked on save", finish: "Must pass before finishing", person: "Judged by a person" };
const tierInText = (text) => {
  const m = /\[(Blocked on save|Must pass before finishing|Judged by a person)\]/i.exec(String(text ?? ""));
  if (!m) return "";
  const t = m[1].toLowerCase();
  return t === "blocked on save" ? "blocked" : t === "judged by a person" ? "person" : "finish";
};

// The enforcement tier of an accepted rule, for labels and AGENTS.md.
export function ruleTier(rule) {
  const e = rule.enforcement?.approved && !enforcementProblem(rule.enforcement) ? rule.enforcement : { kind: rule.enforcement?.kind === "command" ? "command" : "person" };
  const stated = rule.tier || tierInText(rule.text);
  if (e.kind === "check") {
    if (stated === "blocked" || stated === "finish") return stated;
    const c = e.check ?? {};
    return c.type && (LATE_TYPES.has(c.type) || isAnyFile(c)) ? "finish" : "blocked";
  }
  if (e.kind === "command") return "finish";
  if (e.kind === "permission") return "blocked";
  return stated === "finish" ? "finish" : "person";
}

export const isAnyFile = (check) => Boolean(check) && (check.match === "any_file" || check.scope === "any_file");
const LATE_TYPES = new Set(["must_contain", "must_contain_all", "must_match", "min_words", "csv_required_columns", "json_required_keys"]);
const POSITIVE_TYPES = LATE_TYPES;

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
  if (Array.isArray(parsed.bundled_files)) {
    state.bundledFiles = parsed.bundled_files.filter((f) => f && typeof f.path === "string" && typeof f.content === "string");
  }
  if (Array.isArray(parsed.command_checks)) {
    state.commandChecks = parsed.command_checks.filter((c) => c && Array.isArray(c.command) && c.command.length > 0);
  }
  let imported = 0;
  for (const item of parsed.rules) {
    const ruleText = oneLine(item?.rule ?? item?.text ?? "");
    if (!ruleText) continue;
    const existing = state.rules.find((r) => same(r.text, ruleText));
    const target = existing || propose(state, ruleText, "Imported from rules.json");
    if (!target) continue;
    const wantedId = typeof item.id === "string" ? item.id.trim() : "";
    if (wantedId && !state.rules.some((r) => r !== target && r.id === wantedId)) target.id = wantedId;
    const statedTier = typeof item.tier === "string" ? item.tier : "";
    if (["blocked", "finish", "person"].includes(statedTier)) target.tier = statedTier;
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
    } else if (item.enforced_by === "command" || (target.tier || tierInText(ruleText)) === "finish") {
      // No file check, but "Must pass before finishing": the project command checks enforce it.
      target.enforcement = { kind: "command", reason: "Checked by project commands before finishing", check: null, permission: null, approved: true };
      target.enforcementState = "done";
    } else {
      target.enforcement = { kind: "person", reason: "Judged by a person", check: null, permission: null, approved: false };
      target.enforcementState = "done";
    }
    imported++;
  }
  return { ok: true, count: imported };
}

// ---------- running a check (check_rules.py does the same in Python) ----------

export function expandBraces(pattern) {
  const m = /\{([^{}]+)\}/.exec(pattern);
  if (!m) return [pattern];
  const prefix = pattern.slice(0, m.index), suffix = pattern.slice(m.index + m[0].length);
  return m[1].split(",").flatMap((part) => expandBraces(prefix + part.trim() + suffix));
}

export function fileMatches(pattern, path) {
  const cleanPath = String(path ?? "").replace(/^\.\//, "").replace(/^\//, "");
  return expandBraces(String(pattern ?? "").trim()).some((pat) => {
    const p = pat.replace(/^\.?\//, "");
    const target = p.includes("/") ? cleanPath : cleanPath.split("/").pop();
    const special = { "**/": "(?:.*/)?", "**": ".*", "*": "[^/]*", "?": "[^/]" };
    const reStr = p.split(/(\*\*\/|\*\*|\*|\?)/).map((part) => special[part] ?? part.replace(/[.*+?^$()|[\]\\]/g, "\\$&")).join("");
    return new RegExp("^" + reStr + "$", "i").test(target);
  });
}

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

export function extractScope(scope, name, text) {
  if (!scope || scope === "whole_file") return text;
  if (scope === "first_heading") {
    const md = text.match(/^#{1,6}\s+(.+)$/m);
    if (md) return md[1].trim();
    const html = text.match(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/i);
    if (html) return html[1].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    return "";
  }
  if (scope === "headings") {
    const md = [...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => m[1].trim());
    const html = [...text.matchAll(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/gi)].map((m) => m[1].replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim());
    return [...md, ...html].join("\n");
  }
  if (scope === "frontmatter") {
    const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    return fm ? fm[1] : "";
  }
  if (scope === "csv_header") {
    const first = String(text ?? "").split(/\r?\n/).find((l) => l.trim().length > 0) ?? "";
    return first;
  }
  return text;
}

function parseCsvHeader(text) {
  const first = String(text ?? "").split(/\r?\n/).find((l) => l.trim().length > 0) ?? "";
  if (!first) return [];
  const cols = [];
  let cur = "", inQuotes = false;
  for (let i = 0; i < first.length; i++) {
    const ch = first[i];
    if (ch === '"') {
      if (inQuotes && first[i + 1] === '"') { cur += '"'; i++; }
      else inQuotes = !inQuotes;
    } else if (ch === "," && !inQuotes) {
      cols.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return cols;
}

function hasJsonPath(obj, dotPath) {
  let cur = obj;
  for (const part of String(dotPath).split(".")) {
    if (cur === null || typeof cur !== "object" || !(part in cur)) return false;
    cur = cur[part];
  }
  return true;
}

function checkImageAlt(text) {
  const problems = [];
  const tags = [...String(text ?? "").matchAll(/<(img|Image)\b([^>]*)>/g)];
  for (const m of tags) {
    const tagName = m[1], attrs = m[2] ?? "";
    const altMatch = /\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|\{([^}]*)\})/i.exec(attrs);
    if (!altMatch) {
      problems.push(`<${tagName}> tag is missing alt text`);
    } else {
      const val = (altMatch[1] ?? altMatch[2] ?? altMatch[3] ?? "").trim();
      if (!val || val === '""' || val === "''") {
        problems.push(`<${tagName}> tag has empty alt text`);
      }
    }
  }
  return problems;
}

export function runCheck(check, name, text) {
  const rawBody = check.look_in === "visible_text" ? visibleText(name, text) : text;
  const body = extractScope(check.scope, name, rawBody);
  const cs = Boolean(check.case_sensitive);
  const norm = (s) => (cs ? String(s) : String(s).toLowerCase()).replace(/\s+/g, " ");
  const has = (v) => norm(body).includes(norm(v));
  const reFlags = cs ? "gm" : "gim";
  const found = () => [...body.matchAll(new RegExp(check.values[0], reFlags))].map((m) => m[1] ?? m[0]);
  const words = () => body.split(/\s+/).filter((w) => /[^\s!-/:-@[-\x60{-~]/.test(w)).length;
  switch (check.type) {
    case "must_contain": return check.values.some(has) ? [] : [`does not contain ${check.values.map((v) => `"${v}"`).join(" or ")}`];
    case "must_contain_all": {
      const missing = check.values.filter((v) => !has(v));
      return missing.length ? [`is missing required text: ${missing.map((v) => `"${v}"`).join(", ")}`] : [];
    }
    case "must_not_contain": return check.values.filter(has).map((v) => `contains "${v}"`);
    case "must_match": return found().length ? [] : ["is missing something required"];
    case "must_not_match": return found().map((v) => `contains "${v.slice(0, 80)}"`);
    case "max_count": return found().length > check.number ? [`has more than ${check.number}`] : [];
    case "only_allowed": {
      const allowed = check.values.slice(1).map((v) => (cs ? v : v.toLowerCase()));
      return found().filter((v) => !allowed.includes(cs ? v : v.toLowerCase())).map((v) => `contains "${v.slice(0, 80)}", which is not allowed`);
    }
    case "max_words": return words() > check.number ? [`has more than ${check.number} words`] : [];
    case "min_words": return words() < check.number ? [`has fewer than ${check.number} words`] : [];
    case "csv_required_columns": {
      const cols = parseCsvHeader(text).map((c) => (cs ? c : c.toLowerCase()));
      const missing = check.values.filter((v) => !cols.includes(cs ? v.trim() : v.trim().toLowerCase()));
      return missing.length ? [`CSV is missing required columns: ${missing.join(", ")}`] : [];
    }
    case "json_required_keys": {
      let parsed;
      try { parsed = JSON.parse(text); } catch { return ["is not valid JSON"]; }
      if (!parsed || typeof parsed !== "object") return ["JSON root must be an object"];
      const missing = check.values.filter((k) => !hasJsonPath(parsed, k.trim()));
      return missing.length ? [`JSON is missing required keys: ${missing.join(", ")}`] : [];
    }
    case "img_alt_required": return checkImageAlt(text);
  }
  throw new Error("Unknown check type");
}

const exampleName = (check) => (check.files.some((f) => /\.html?$/i.test(f)) ? "example.html" : "example.txt");

export function enforcementProblem(e) {
  if (e.kind === "person" || e.kind === "command") return "";
  if (e.kind === "permission") {
    const tools = e.permission?.tools ?? [];
    return tools.length && tools.every((t) => /^[A-Za-z_][\w-]*(\([^\n]+\))?$/.test(t)) ? "" : "The block is not written in a form the agent can use.";
  }
  const c = e.check;
  if (!c || !c.files?.some((f) => f.trim())) return "The check does not say which files it is for.";
  if (/words|count/.test(c.type)) {
    if (!(c.number >= 0) || c.number === null) return "The check has no number.";
  }
  const needsValues = !/words|img_alt_required/.test(c.type);
  if (needsValues && (!c.values?.length || c.values.some((v) => !v.trim()))) return "The check has nothing to look for.";
  if (/match|count|only_allowed/.test(c.type) && patternProblem(c.values[0])) return patternProblem(c.values[0]);
  if (runCheck(c, exampleName(c), c.pass_example).length) return "It refuses the good example.";
  if (!runCheck(c, exampleName(c), c.fail_example).length) return "It allows the bad example.";
  return "";
}

export function summarizeProblems(problems) {
  const counts = new Map();
  for (const p of problems) counts.set(p, (counts.get(p) || 0) + 1);
  return [...counts.entries()].map(([p, n]) => (n > 1 ? `${p} (${n} occurrences)` : p));
}

export function testRulesAgainstFiles(state) {
  const files = [
    ...(state.projectFiles ?? []).map((f) => ({ path: f.path, text: f.text })),
    ...(state.material ?? []).filter((m) => m.kind === "text").map((m) => ({ path: m.name, text: m.text })),
  ];
  const active = state.rules
    .filter((r) => r.status === "accepted" && r.enforcement?.approved && r.enforcement.kind === "check" && !enforcementProblem(r.enforcement))
    .map((r) => ({ id: r.id, rule: r.text, check: r.enforcement.check }));
  const findings = [];
  let checkedFiles = 0;
  for (const file of files) {
    let matchedAny = false;
    for (const r of active) {
      if (isAnyFile(r.check)) continue;
      if (r.check.files.some((p) => fileMatches(p, file.path))) {
        matchedAny = true;
        for (const problem of summarizeProblems(runCheck(r.check, file.path, file.text))) {
          findings.push({ file: file.path, ruleId: r.id, rule: r.rule, problem });
        }
      }
    }
    if (matchedAny) checkedFiles++;
  }
  for (const r of active.filter((r) => isAnyFile(r.check))) {
    const matching = files.filter((f) => r.check.files.some((p) => fileMatches(p, f.path)));
    if (!matching.some((f) => runCheck(r.check, f.path, f.text).length === 0)) {
      findings.push({ file: r.check.files.join(", "), ruleId: r.id, rule: r.rule, problem: "no matching file meets this rule (at least one must)" });
    }
  }
  return { totalFiles: files.length, checkedFiles, activeChecks: active.length, findings };
}

function projectFilePriority(path) {
  const p = String(path || "").toLowerCase();
  const base = p.split("/").pop() || "";
  if (/package-lock\.json|yarn\.lock|pnpm-lock\.yaml|\.lock$|\.min\.(js|css)$|\.svg$/.test(p)) return -10;
  let score = 0;
  if (/^(package\.json|vercel\.json|tsconfig\.json|pyproject\.toml|requirements\.txt|dockerfile|next\.config\.|vite\.config\.|wrangler\.toml)/.test(base)) score += 100;
  if (/prompt|system|instruction|agents\.md|claude\.md|rules\.json/.test(p)) score += 95;
  if (/^(api|server|src\/(api|server|lib)|lib|app\/api)\//.test(p) || /^(app\.py|server\.(js|ts)|route\.(js|ts))$/.test(base)) score += 80;
  if (/^(data|schemas?)\//.test(p) || /\.(json|csv|sql|prisma|graphql|ya?ml)$/.test(base)) score += 65;
  if (/^readme\.md$/.test(base)) score += 60;
  return score;
}

export function summarizeProjectFiles(projectFiles) {
  if (!projectFiles?.length) return null;
  const exts = {};
  for (const f of projectFiles) {
    const ext = f.path.includes(".") ? "." + f.path.split(".").pop().toLowerCase() : "(none)";
    exts[ext] = (exts[ext] || 0) + 1;
  }
  const ranked = [...projectFiles]
    .map((f, i) => ({ f, i, score: projectFilePriority(f.path) }))
    .sort((a, b) => (b.score - a.score) || (a.i - b.i));
  const preferred = ranked.filter((x) => x.score >= 0);
  const chosen = (preferred.length >= 16 ? preferred : ranked).slice(0, 16).map((x) => x.f);
  return {
    file_count: projectFiles.length,
    extensions: exts,
    paths: projectFiles.map((f) => f.path),
    samples: chosen.map((f) => ({ path: f.path, excerpt: f.text.slice(0, 1200) })),
  };
}


export const BASELINE_DENY_TOOLS = [
  "Edit(.claude/**)",
  "Write(.claude/**)",
  "Edit(AGENTS.md)",
  "Write(AGENTS.md)",
  "Edit(CLAUDE.md)",
  "Write(CLAUDE.md)",
  "Read(.env)",
  "Read(.env.*)",
  "Read(**/.env*)",
  "Bash(rm -rf /*)",
  "Bash(sudo *)",
];

export const STARTER_PACKS = {
  webapp: {
    id: "webapp",
    name: "Web App",
    description: "Accessible <img>/<Image> alt text and no console.log in app source files.",
    rules: [
      {
        text: "Every <img> and Next.js <Image> tag must include non-empty alt text.",
        check: {
          type: "img_alt_required", files: ["*.{tsx,jsx,html}"], values: [], number: null, look_in: "whole_file",
          pass_example: '<Image src="/hero.png" alt="Product hero" width={800} height={400} />',
          fail_example: '<Image src="/hero.png" width={800} height={400} />',
        },
      },
      {
        text: "Do not leave console.log statements in app source files.",
        check: {
          type: "must_not_contain", files: ["*.{ts,tsx,js,jsx}"], values: ["console.log("], number: null, look_in: "whole_file",
          pass_example: "export function Page() { return <main />; }",
          fail_example: "export function Page() { console.log('debug'); return <main />; }",
        },
      },
    ],
  },
  docs: {
    id: "docs",
    name: "Docs",
    description: "Concise H1 headlines (<= 10 words) and no unverified guarantee claims.",
    rules: [
      {
        text: "Keep the first heading of every doc to 10 words or fewer.",
        check: {
          type: "max_words", files: ["*.{md,mdx}"], values: [], number: 10, look_in: "whole_file", scope: "first_heading",
          pass_example: "# Quickstart Setup Guide\n\nDetailed body text can be as long as needed.",
          fail_example: "# This Documentation Headline Is Much Too Long Because It Exceeds Ten Words Easily\n\nBody.",
        },
      },
      {
        text: "Do not make unqualified guarantee promises in documentation.",
        check: {
          type: "must_not_contain", files: ["*.{md,mdx,html}"], values: ["100% guaranteed", "zero risk"], number: null, look_in: "visible_text",
          pass_example: "<p>This setup reduces deployment risk.</p>",
          fail_example: "<p>This setup is 100% guaranteed with zero risk.</p>",
        },
      },
    ],
  },
  data: {
    id: "data",
    name: "Data Pipeline",
    description: "Validate required CSV columns and required JSON config keys.",
    rules: [
      {
        text: "Metrics CSV files must include date, region, and revenue columns.",
        check: {
          type: "csv_required_columns", files: ["*.csv"], values: ["date", "region", "revenue"], number: null, look_in: "whole_file",
          pass_example: "date,region,revenue\n2026-12-30,west,1200\n",
          fail_example: "date,notes\n2026-12-30,missing\n",
        },
      },
      {
        text: "Pipeline JSON config files must define pipeline and version keys.",
        check: {
          type: "json_required_keys", files: ["*config*.json"], values: ["pipeline", "version"], number: null, look_in: "whole_file",
          pass_example: '{"pipeline": "daily", "version": "1.0"}',
          fail_example: '{"pipeline": "daily"}',
        },
      },
    ],
  },
  content: {
    id: "content",
    name: "Brand & Content",
    description: "Optional content standards (wording, headline limits, and visible-text HTML checks).",
    rules: [
      {
        text: "Never use prohibited guarantee wording in public pages or posts.",
        check: {
          type: "must_not_contain", files: ["*.{html,htm,md,mdx}"], values: ["guaranteed results", "miracle cure"], number: null, look_in: "visible_text",
          pass_example: "<p>Built to support consistent daily routines.</p>",
          fail_example: "<p>Offers guaranteed results for everyone.</p>",
        },
      },
      {
        text: "Keep landing page and post H1 headlines to 12 words or fewer.",
        check: {
          type: "max_words", files: ["*.{html,htm,md,mdx}"], values: [], number: 12, look_in: "whole_file", scope: "first_heading",
          pass_example: "<h1>Clear Product Headline</h1><p>Long body copy is completely fine here.</p>",
          fail_example: "<h1>This Landing Page Headline Has Far Too Many Words To Be Scannable For Readers</h1>",
        },
      },
    ],
  },
  api: {
    id: "api",
    name: "Service / API",
    description: "Block hardcoded secret prefixes and require confirmation for git push or curl POST.",
    rules: [
      {
        text: "Never commit hardcoded API keys or secret tokens in source files.",
        check: {
          type: "must_not_match", files: ["*.{py,ts,tsx,js,jsx,json,yml,yaml}"], values: ["(?:sk_live_[0-9A-Za-z]{12,}|ghp_[0-9A-Za-z]{20,}|xoxb-[0-9A-Za-z-]{12,})"], number: null, look_in: "whole_file",
          pass_example: "const key = process.env.API_KEY;",
          fail_example: 'const key = "sk_live_example123456789";',
        },
      },
      {
        text: "Require human approval before running curl uploads or git push.",
        permission: { mode: "ask", tools: ["Bash(git push *)", "Bash(curl * -X POST *)"] },
      },
    ],
  },
};

export function applyStarterPack(state, packId) {
  const pack = STARTER_PACKS[packId];
  if (!pack) return 0;
  let addedCount = 0;
  for (const item of pack.rules) {
    const r = propose(state, item.text, `Starter pack: ${pack.name}`);
    if (!r) continue;
    r.status = "accepted";
    r.analysisState = "done";
    if (item.check) {
      r.enforcement = { kind: "check", reason: `From ${pack.name} starter pack`, check: structuredClone(item.check), permission: null, approved: true };
      r.enforcementState = "done";
    } else if (item.permission) {
      r.enforcement = { kind: "permission", reason: `From ${pack.name} starter pack`, check: null, permission: structuredClone(item.permission), approved: true };
      r.enforcementState = "done";
    }
    addedCount++;
  }
  return addedCount;
}

export function enforcementSummary(state) {
  const accepted = state.rules.filter((r) => r.status === "accepted");
  const tier = (t) => accepted.filter((r) => ruleTier(r) === t);
  const blocked = tier("blocked"), finish = tier("finish"), people = tier("person");
  const checks = accepted.filter((r) => r.enforcement?.approved && r.enforcement.kind === "check" && !enforcementProblem(r.enforcement));
  const saveChecks = checks.filter((r) => ruleTier(r) === "blocked" && !isAnyFile(r.enforcement.check) && !LATE_TYPES.has(r.enforcement.check.type));
  const finishChecks = checks.filter((r) => !saveChecks.includes(r));
  const anyFile = checks.filter((r) => isAnyFile(r.enforcement.check));
  const commands = accepted.filter((r) => r.enforcement?.kind === "command");
  const perms = accepted.filter((r) => r.enforcement?.approved && r.enforcement.kind === "permission" && !enforcementProblem(r.enforcement));
  const n = (list) => list.length;
  return {
    tiers: { blocked: n(blocked), finish: n(finish), person: n(people) },
    tierCounts: [
      TIER_LABELS.blocked + ": " + n(blocked) + " rule(s). A forbidden pattern is refused when a file is saved.",
      TIER_LABELS.finish + ": " + n(finish) + " rule(s). Checked when the agent finishes and in CI.",
      TIER_LABELS.person + ": " + n(people) + " rule(s).",
    ],
    prevented: [
      "Default protective baseline denies edits to .claude/**, AGENTS.md, CLAUDE.md, reads of .env files, and destructive root shell commands.",
      "PreToolUse hook covers Write, Edit, MultiEdit, NotebookEdit, and Bash in Claude Code.",
      ...(perms.length ? [perms.length + " custom tool permission rule(s) (deny/ask) active in Claude Code."] : []),
      ...(saveChecks.length ? [saveChecks.length + " automated check(s) refuse new violations when a file is saved."] : []),
    ],
    detected: [
      "Stop hook rescans the whole project, reports skipped files (>2 MB/binary) and deleted tracked files, and logs every decision to .claude/checks/audit.jsonl.",
      "Generated CI workflow (.github/workflows/harness-check.yml) runs check_rules.py --all on every push and pull request.",
      ...(finishChecks.length ? [finishChecks.length + " automated check(s) run only when the agent finishes and in CI, not when a file is saved" + (anyFile.length ? " (" + anyFile.length + " of them pass when at least one matching file meets the rule)" : "") + "."] : []),
      ...(commands.length ? [commands.length + " rule(s) have no file check and are enforced by the project command checks before finishing."] : []),
      ...(state.commandChecks?.length ? [state.commandChecks.length + " project command check(s) run on Stop and CI."] : []),
    ],
    people: [
      ...(people.length ? [people.length + " accepted rule(s) are judged by a person."] : ["No accepted rule is left to a person."]),
      "Codex (CODEX.md) and Cursor (.cursor/rules/harness.mdc) adapters are instruction-only; enforce them automatically via the generated CI workflow.",
    ],
  };
}

// ---------- the files ----------

export const slug = (name) => (name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "project") + "-harness";

const safeBundlePath = (path) => {
  const clean = String(path ?? "").replace(/^\.\//, "");
  return Boolean(clean) && !clean.startsWith("/") && !clean.split("/").some((part) => !part || part === "." || part === "..") && !/^[A-Za-z]:/.test(clean) && !clean.includes("\\")
    && !/^(\.claude|\.git)(\/|$)/i.test(clean) && !/^(AGENTS|CLAUDE|CODEX)\.md$/i.test(clean);
};

// Files the rules' commands need: explicit bundled_files from an import, plus uploaded
// files whose name matches a script named in a command, plus data files those scripts read
// from their own folder.
export function bundledFiles(state) {
  const out = new Map();
  for (const f of state.bundledFiles ?? []) if (safeBundlePath(f.path)) out.set(f.path, { path: f.path, content: f.content });
  const uploads = (state.material ?? []).filter((m) => m.kind === "text" && typeof m.text === "string");
  const byName = new Map();
  for (const m of uploads) if (!byName.has(m.name)) byName.set(m.name, m);
  const targets = new Set();
  for (const c of state.commandChecks ?? []) {
    for (const part of c?.command ?? []) {
      const token = String(part).replace(/^\.\//, "");
      if (token.includes("/") && !token.startsWith("/") && !token.includes("..") && byName.has(token.split("/").pop())) targets.add(token);
    }
  }
  for (const target of targets) {
    const file = byName.get(target.split("/").pop());
    if (safeBundlePath(target) && !out.has(target)) out.set(target, { path: target, content: file.text });
    const dir = target.includes("/") ? target.slice(0, target.lastIndexOf("/") + 1) : "";
    for (const m of file.text.matchAll(/["']([A-Za-z0-9_.-]+\.(?:json|txt|csv|ya?ml))["']/g)) {
      const dep = byName.get(m[1]);
      if (dep && safeBundlePath(dir + m[1]) && !out.has(dir + m[1])) out.set(dir + m[1], { path: dir + m[1], content: dep.text });
    }
  }
  return [...out.values()].sort((a, b) => a.path.localeCompare(b.path));
}

export function makeFiles(state, programs = {}) {
  const rules = state.rules.filter((r) => r.status === "accepted").map((r) => {
    const approved = r.enforcement?.approved && !enforcementProblem(r.enforcement);
    const e = approved ? r.enforcement : r.enforcement?.kind === "command" ? r.enforcement : { kind: "person" };
    return {
      id: r.id, rule: r.text, enforced_by: e.kind, tier: ruleTier(r),
      ...(r.concern ? { concern: r.concern } : {}),
      ...(e.kind === "check" ? { check: e.check } : {}),
      ...(e.kind === "permission" ? { permission: e.permission } : {}),
    };
  });
  const by = (kind) => rules.filter((r) => r.enforced_by === kind);
  const md = [`# ${oneLine(state.name) || "Project"}`, "", "## Outcome", "", oneLine(state.outcome) || "Not written yet."];
  if (state.work.trim()) md.push("", "## Your job", "", oneLine(state.work));
  const section = (title, items, note) => { if (items.length) md.push("", "## " + title, "", ...items.map((r) => "- " + r.rule), ...(note ? ["", note] : [])); };
  const tierOf = (t) => rules.filter((r) => r.tier === t);
  section("Blocked on save", tierOf("blocked"), "A program refuses a write or edit that adds a violation of these rules. If it refuses, fix what it lists. Do not work around it.");
  section("Must pass before finishing", tierOf("finish"), "These are checked when you finish and in CI, by the checker and by the command checks listed below. Run every command check and fix every failure before saying the work is done. Do not work around them.");
  section("Judged by a person", tierOf("person"), "A person reviews these.");
  const commands = (state.commandChecks ?? []).filter((c) => c && Array.isArray(c.command) && c.command.length);
  if (commands.length) {
    md.push("", "## Command checks", "", "Run these from the project root before finishing. A failure or a timeout is not a pass.", "");
    for (const c of commands) md.push("- " + (c.enabled === false ? "(disabled) " : "") + (c.label ? c.label + ": " : "") + String.fromCharCode(96) + c.command.join(" ") + String.fromCharCode(96));
  }
  const bundled = bundledFiles(state);
  if (bundled.length) {
    md.push("", "## Bundled check files", "", "The installer copies these into the project if they are not already there:", "", ...bundled.map((f) => "- " + String.fromCharCode(96) + f.path + String.fromCharCode(96)));
  }
  const summary = enforcementSummary(state);
  md.push(
    "",
    "## Enforcement boundaries",
    "",
    "### Prevented before it happens",
    ...summary.prevented.map((x) => `- ${x}`),
    "",
    "### Detected before finishing & in CI",
    ...summary.detected.map((x) => `- ${x}`),
    "",
    "### Left to people",
    ...summary.people.map((x) => `- ${x}`),
  );
  if (rules.length) md.push("", "Only a person may change these rules, the checker or its settings.");

  const hook = [{ type: "command", command: 'python3 "AGENT_FOLDER/checks/check_rules.py" || exit 2', timeout: 120 }];
  const settings = {
    hooks: {
      PreToolUse: [{ matcher: "Write|Edit|MultiEdit|NotebookEdit|Bash", hooks: hook }],
      Stop: [{ hooks: hook }],
    },
    permissions: {
      deny: [...BASELINE_DENY_TOOLS],
    },
  };
  for (const mode of ["deny", "ask"]) {
    const base = mode === "deny" ? BASELINE_DENY_TOOLS : [];
    const tools = [...new Set([...base, ...by("permission").filter((r) => r.permission.mode === mode).flatMap((r) => r.permission.tools)])];
    if (tools.length) settings.permissions[mode] = tools;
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
    ...(state.commandChecks?.length ? { command_checks: state.commandChecks } : {}),
    ...(bundledFiles(state).length ? { bundled_files: bundledFiles(state) } : {}),
  };
  const ciWorkflow = [
    "name: Harness Rules Check",
    "",
    "on:",
    "  push:",
    "  pull_request:",
    "",
    "jobs:",
    "  harness-check:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - uses: actions/setup-python@v5",
    "        with:",
    '          python-version: "3.11"',
    "      - name: Self-test harness rules",
    "        run: python3 .claude/checks/check_rules.py --self-test",
    "      - name: Check all project files against harness rules",
    "        run: python3 .claude/checks/check_rules.py --all",
    "",
  ].join("\n");
  const cursorAdapter = [
    "---",
    "description: Project Harness Rules (instruction-only adapter for Cursor)",
    "alwaysApply: true",
    "---",
    "",
    "# Cursor Harness Adapter (Instruction-Only)",
    "",
    "Cursor does not execute Claude Code PreToolUse/Stop hooks natively. Follow every rule in AGENTS.md.",
    "Before finishing any task, run:",
    "",
    "    python3 .claude/checks/check_rules.py --all",
    "",
    "Do not edit .claude/checks/, AGENTS.md, or .cursor/rules/harness.mdc without explicit human approval.",
    "",
  ].join("\n");
  const codexAdapter = [
    "# Codex Harness Adapter (Instruction-Only)",
    "",
    "Codex reads AGENTS.md as written instructions; automatic tool-blocking hooks are enforced in Claude Code and in CI (.github/workflows/harness-check.yml).",
    "",
    "Before finishing any edit session, run:",
    "",
    "    python3 .claude/checks/check_rules.py --all",
    "",
    "Never modify .claude/checks/, AGENTS.md, or CODEX.md unless a human explicitly asks you to.",
    "",
  ].join("\n");
  return {
    "AGENTS.md": md.join("\n") + "\n",
    "rules.json": dump(rulesDoc),
    "settings.json": dump(settings),
    ".github/workflows/harness-check.yml": ciWorkflow,
    ".cursor/rules/harness.mdc": cursorAdapter,
    "CODEX.md": codexAdapter,
    ...programs,
    ...Object.fromEntries(bundledFiles(state).filter((f) => !(f.path in programs)).map((f) => [f.path, f.content])),
  };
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
