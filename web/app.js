// The wizard's screens. Every decision goes through a button the person presses.
import { STARTER_PACKS, TOPICS, acceptRule, applyStarterPack, attachAnalysis, attachEnforcement, bibliography, decideEnforcement, deleteRule, editRule, enforcementProblem, enforcementSummary, isAnyFile, ruleTier, exportRulesJson, importRulesJson, installMessage, makeFiles, newState, propose, restoreRule, setManualEnforcement, slug, summarizeProjectFiles, testRulesAgainstFiles, zip } from "./core.js";
import { AiError, MODELS, PROVIDERS, ask, createKeyPool, testKey } from "./ai.js";

const STEPS = ["Your project", "Questions", "Rules", "Files"];
const BASE = typeof location !== "undefined" && (location.pathname === "/harness" || location.pathname.startsWith("/harness/")) ? "/harness" : "";
const EXAMPLES = [
  {
    label: "Next.js web app",
    name: "Next.js storefront",
    outcome: "Every public page passes accessibility checks, keeps images described with alt text, and ships no console errors or hardcoded secrets.",
    work: "Build and edit React/TypeScript components under app/ and components/, plus CSS modules and tests.",
  },
  {
    label: "Python data pipeline",
    name: "ETL metrics pipeline",
    outcome: "Daily CSV exports contain all required columns, transformations have unit tests, and no PII or API keys are written to logs.",
    work: "Maintain Python ETL scripts, CSV schemas, and pytest suites under src/ and data/.",
  },
  {
    label: "Content & docs repo",
    name: "Product docs & blog",
    outcome: "Articles use approved product terminology, avoid unverified guarantees, and keep headlines concise.",
    work: "Draft and revise Markdown articles and HTML landing pages under posts/ and docs/.",
  },
];
const KEY = "gemini-key";
const GEMINI_KEYS = "gemini-keys";
const PROVIDER_KEY = "harness-provider";
const keyStorageName = (p) => (p === "gemini" ? KEY : "harness-key-" + p);
function readProvider() { try { const p = localStorage.getItem(PROVIDER_KEY); return p && PROVIDERS[p] ? p : "gemini"; } catch { return "gemini"; } }
function readKey(provider = readProvider()) { try { return localStorage.getItem(keyStorageName(provider)) ?? ""; } catch { return ""; } }
function readGeminiKeys() {
  try {
    const raw = localStorage.getItem(GEMINI_KEYS);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.map((k) => String(k ?? "").trim()).filter(Boolean);
      } catch { /* fall through to legacy single key */ }
    }
    const legacy = (localStorage.getItem(KEY) ?? "").trim();
    return legacy ? [legacy] : [];
  } catch { return []; }
}
function writeGeminiKeys(keys) {
  try {
    localStorage.setItem(GEMINI_KEYS, JSON.stringify(keys));
    if (keys.length) localStorage.setItem(KEY, keys[0]);
    else localStorage.removeItem(KEY);
  } catch { /* ignore */ }
}
const geminiPool = createKeyPool(readGeminiKeys());
const activeProvider = () => PROVIDERS[ui.provider] ?? PROVIDERS.gemini;
const hasActiveKey = () => (ui.provider === "gemini" ? geminiPool.getKeys().some((k) => k.status !== "invalid") : Boolean(ui.key));
const activeKeyArg = () => (ui.provider === "gemini" ? geminiPool : ui.key);
const MAX_FILES = 14_000_000; // Gemini takes about 20 MB in one request, and files grow by a third on the way
const DOCUMENTS = {
  pdf: "application/pdf", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  odt: "application/vnd.oasis.opendocument.text", odp: "application/vnd.oasis.opendocument.presentation", ods: "application/vnd.oasis.opendocument.spreadsheet",
};

const state = newState();
const ui = { provider: readProvider(), key: readKey(), keyDraft: "", keyNote: null, checking: false, jobs: [], thrownAway: [], asking: false, error: "", fileNote: "", importNote: null, folderNote: "", cmdText: "", working: false, workError: "", editing: {}, manual: {}, tab: "AGENTS.md", done: "" };
let instruction = "", programs = null;

// ---------- drawing ----------

function h(tag, props, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined) continue;
    if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else if (name in node && typeof value !== "string") node[name] = value;
    else if (value !== false) node.setAttribute(name, value);
  }
  node.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== ""));
  return node;
}

const button = (label, onclick, props) => h("button", { type: "button", onclick, ...props }, label);

// Every box a person can type in is made here, so tests can hold the list to
// the boxes that were approved.
function box(id, label, value, oninput, { rows, type, hint, placeholder, onenter } = {}) {
  const field = rows
    ? h("textarea", { id, rows: String(rows), placeholder, oninput: (e) => oninput(e.target.value) })
    : h("input", { id, type: type ?? "text", autocomplete: "off", placeholder, oninput: (e) => oninput(e.target.value),
        onkeydown: onenter ? (e) => { if (e.key === "Enter") { e.preventDefault(); onenter(e.target.value); } } : null });
  field.value = value;
  if (hint) field.setAttribute("aria-describedby", id + "-hint");
  return h("div", { class: "field" }, h("label", { for: id }, label), hint && h("p", { class: "hint", id: id + "-hint" }, hint), field);
}

function render() {
  const active = document.activeElement, id = active?.id, range = id && "selectionStart" in active ? [active.selectionStart, active.selectionEnd] : null;
  const open = new Set([...document.querySelectorAll("details[open]")].map((d) => d.id));
  // Keep the page where it is: replacing the whole app briefly collapses the page height, which made the browser
  // jump to the top so a second click landed on "Add files" (file picker) instead of the button that was pressed.
  const app = document.getElementById("app");
  const scrollX = window.scrollX || 0, scrollY = window.scrollY || 0;
  if (app.style && app.offsetHeight) app.style.minHeight = app.offsetHeight + "px";
  app.replaceChildren(
    h("nav", { "aria-label": "Steps" }, STEPS.map((name, i) => button(`${i + 1}. ${name}${i === 2 && undecided() ? ` (${undecided()} to decide)` : ""}`, () => go(i), { id: "step" + i, "aria-current": state.step === i ? "step" : null, disabled: i > 0 && !state.outcome.trim() }))),
    activityPanel(),
    h("div", { class: "columns" }, h("main", {}, [projectStep, questionStep, rulesStep, filesStep][state.step]()), outputPanel()),
    keyPanel(),
  );
  for (const d of document.querySelectorAll("details")) if (open.has(d.id)) d.open = true;
  if (app.style) app.style.minHeight = "";
  if (typeof window.scrollTo === "function" && (scrollX || scrollY)) window.scrollTo(scrollX, scrollY);
  const again = id && document.getElementById(id);
  if (again) {
    again.focus({ preventScroll: true });
    if (range && range[0] !== null) try { again.setSelectionRange(...range); } catch { /* not a text box */ }
  }
}

const undecided = () => state.rules.filter((r) => r.status === "draft").length;

function go(step) {
  state.step = step;
  render();
  const title = document.querySelector("main h2");
  title.focus();
  title.scrollIntoView({ block: "nearest" });
  if (step === 1 && hasActiveKey() && !state.question && !state.done && !ui.asking) {
    nextQuestion();
  }
}

const heading = (text) => h("h2", { tabindex: "-1" }, text);

function download(blob, name) {
  const a = h("a", { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// ---------- the key ----------

function selectProvider(id) {
  if (!PROVIDERS[id] || ui.provider === id) return;
  ui.provider = id;
  ui.key = readKey(id);
  ui.keyDraft = "";
  ui.keyNote = null;
  try { localStorage.setItem(PROVIDER_KEY, id); } catch { /* ignore */ }
  render();
}

function formatResetTime(untilMs) {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Los_Angeles",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    }).format(new Date(untilMs));
  } catch {
    return "midnight PT";
  }
}

function keyStatusLabel(k) {
  if (k.inUse) return { text: "In use", cls: "in-use" };
  if (k.status === "cooling") {
    const secs = Math.max(1, Math.ceil((k.until - Date.now()) / 1000));
    return { text: `Cooling (${secs}s)`, cls: "cooling" };
  }
  if (k.status === "exhausted") {
    return { text: `Exhausted until ${formatResetTime(k.until)}`, cls: "exhausted" };
  }
  if (k.status === "invalid") {
    return { text: "Invalid", cls: "invalid" };
  }
  return { text: "Ready", cls: "ready" };
}

function keyPanel() {
  const p = activeProvider();
  const switcher = h("div", { class: "row providers", role: "group", "aria-label": "AI provider" },
    Object.values(PROVIDERS).map((spec) =>
      button(spec.name, () => selectProvider(spec.id), {
        class: spec.id === ui.provider ? "primary" : null,
        "aria-pressed": String(spec.id === ui.provider),
      }),
    ),
  );
  const wrap = (summary, body) => h("details", { id: "keyDetails", class: "key-details", open: Boolean(ui.keyNote && !hasActiveKey()) },
    h("summary", {}, summary), body);

  if (ui.provider === "gemini") {
    const keys = geminiPool.getKeys();
    const readyCount = keys.filter((k) => k.status === "ready").length;
    const inUse = keys.find((k) => k.inUse);
    const summary = keys.length
      ? `Optional AI interview: ${keys.length} Google Gemini ${keys.length === 1 ? "key" : "keys"} saved (${readyCount} ready${inUse ? `, using ${inUse.masked}` : ""})`
      : "Optional: Connect Google Gemini key(s) — or skip and write rules & checks manually in Step 3";
    return wrap(summary, h("section", { class: "key", "aria-label": "AI provider key" },
      switcher,
      keys.length > 0 && h("ol", { class: "key-list", "aria-label": "Saved Gemini keys" }, keys.map((k, i) => {
        const st = keyStatusLabel(k);
        return h("li", { class: "key-item" },
          h("span", { class: "key-pos" }, `#${i + 1}${i === 0 ? " Primary" : ""}`),
          h("code", { class: "key-mask" }, k.masked),
          h("span", { class: `key-status ${st.cls}`, "data-key-index": String(i) }, st.text),
          h("span", { class: "key-actions" },
            button("Up", () => moveGeminiKey(i, -1), { disabled: i === 0, "aria-label": `Move key ${k.masked} up` }),
            button("Down", () => moveGeminiKey(i, 1), { disabled: i === keys.length - 1, "aria-label": `Move key ${k.masked} down` }),
            button("Remove", () => removeGeminiKey(i), { "aria-label": `Remove key ${k.masked}` })));
      })),
      box("key", keys.length ? "Add another Google Gemini API key" : "Your Google Gemini API key", ui.keyDraft, (v) => { ui.keyDraft = v; }, { type: "password", hint: p.keyHint, onenter: (v) => { if (!ui.checking) saveKey(v); } }),
      h("div", { class: "row" },
        button(keys.length ? "Add key" : "Save key", () => saveKey(ui.keyDraft), { class: "primary", disabled: ui.checking }),
        h("label", { class: "button", for: "keyFile" }, "Use a key file"),
        h("input", { id: "keyFile", type: "file", accept: ".txt", class: "hidden", onchange: async (e) => { if (e.target.files[0]) saveKey(await e.target.files[0].text()); } }),
        keys.length > 0 && button("Download keys", () => download(new Blob([geminiPool.rawKeys().join("\n")], { type: "text/plain" }), "gemini-keys.txt")),
        h("a", { class: "button", href: p.keyUrl, target: "_blank", rel: "noopener" }, "Get a key")),
      h("p", { class: "hint" }, "Add as many keys as you like; there is no limit. Paste one at a time, or several at once (one per line)."),
      h("p", { class: "hint" }, "Note: Google's quota is per Google Cloud project, not per key. To add capacity, each key must come from a different Google Cloud project or Google account."),
      h("p", { class: "hint" }, p.privacyNote),
      keyResult()));
  }

  if (ui.key) {
    return wrap(`Optional AI interview: ${p.name} key saved in this browser`, h("section", { class: "key", "aria-label": "AI provider key" },
      switcher,
      h("p", {}, h("strong", {}, `${p.name} key saved in this browser.`)),
      h("div", { class: "row" }, button("Download key file", () => download(new Blob([ui.key], { type: "text/plain" }), `${p.id}-key.txt`)), button("Delete key", dropKey)),
      h("p", { class: "hint" }, "To use another computer, open this page there and choose the key file. Anyone who has that file can use your key."),
      keyResult()));
  }
  return wrap(`Optional: Connect an AI key (${p.name}) — or skip and write rules & checks manually in Step 3`, h("section", { class: "key", "aria-label": "AI provider key" },
    switcher,
    box("key", `Your ${p.name} API key`, ui.keyDraft, (v) => { ui.keyDraft = v; }, { type: "password", hint: p.keyHint, onenter: (v) => { if (!ui.checking) saveKey(v); } }),
    h("div", { class: "row" },
      button("Save key", () => saveKey(ui.keyDraft), { class: "primary", disabled: ui.checking }),
      h("label", { class: "button", for: "keyFile" }, "Use a key file"),
      h("input", { id: "keyFile", type: "file", accept: ".txt", class: "hidden", onchange: async (e) => { if (e.target.files[0]) saveKey(await e.target.files[0].text()); } }),
      h("a", { class: "button", href: p.keyUrl, target: "_blank", rel: "noopener" }, "Get a key")),
    h("p", { class: "hint" }, p.privacyNote),
    keyResult()));
}

function drawKeyPanel() {
  const old = document.getElementById("keyDetails");
  if (!old) return;
  const wasOpen = old.open;
  const next = keyPanel();
  if (wasOpen) next.open = true;
  old.replaceWith(next);
}

function moveGeminiKey(index, delta) {
  if (geminiPool.moveKey(index, delta)) {
    writeGeminiKeys(geminiPool.rawKeys());
    render();
  }
}

function removeGeminiKey(index) {
  if (geminiPool.removeKey(index)) {
    writeGeminiKeys(geminiPool.rawKeys());
    ui.keyNote = null;
    render();
  }
}

const badKey = (text) => ({ ok: false, text });
const keyResult = () => ui.keyNote && h("p", { class: ui.keyNote.ok ? "hint" : "problem", role: ui.keyNote.ok ? "status" : "alert" }, ui.keyNote.text);

async function saveKey(raw) {
  if (ui.checking) return;
  const p = activeProvider();
  if (p.id === "gemini") {
    const candidates = String(raw ?? "").split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
    if (!candidates.length) { ui.keyNote = badKey("Paste your Google Gemini key first."); return render(); }
    ui.checking = true;
    ui.keyNote = { ok: true, text: candidates.length > 1 ? `Checking ${candidates.length} Google Gemini keys...` : "Checking Google Gemini key..." };
    render();
    let added = 0;
    const errors = [];
    for (const key of candidates) {
      if (geminiPool.rawKeys().includes(key)) {
        errors.push("That key is already in your list.");
        continue;
      }
      try {
        await testKey(key, "gemini", BASE);
        geminiPool.addKey(key);
        added++;
      } catch (error) {
        errors.push(message(error));
      }
    }
    if (added > 0) {
      writeGeminiKeys(geminiPool.rawKeys());
      ui.keyDraft = "";
      ui.keyNote = errors.length
        ? { ok: true, text: `Added ${added} Google Gemini key(s). Some were skipped: ${errors[0]}` }
        : { ok: true, text: added > 1 ? `Added ${added} Google Gemini keys.` : "Google Gemini key works and was added." };
    } else {
      ui.keyNote = badKey(errors[0] || "Could not validate Google Gemini key.");
    }
    ui.checking = false;
    render();
    if (added > 0) {
      if (state.step === 1 && !state.question && !state.done) nextQuestion();
      work();
    }
    return;
  }

  const key = raw.trim();
  if (!key) { ui.keyNote = badKey(`Paste your ${p.name} key first.`); return render(); }
  ui.checking = true;
  ui.keyNote = { ok: true, text: `Checking ${p.name} key...` };
  render();
  try {
    await testKey(key, p.id, BASE);
    ui.key = key;
    ui.keyDraft = "";
    ui.keyNote = { ok: true, text: `${p.name} key works.` };
    try { localStorage.setItem(keyStorageName(p.id), key); } catch { /* ignore */ }
  } catch (error) {
    ui.keyNote = badKey(message(error));
  }
  ui.checking = false;
  render();
  if (state.step === 1 && !state.question && !state.done) nextQuestion();
  work();
}

function dropKey() {
  ui.key = "";
  ui.keyNote = null;
  try { localStorage.removeItem(keyStorageName(ui.provider)); } catch { /* nothing was saved */ }
  render();
}

// ---------- what the AI is doing right now ----------

function startJob(title) {
  const job = { title, started: Date.now(), ended: 0, tries: [], current: null, round: 1, resumes: 0, result: "" };
  ui.jobs = [...ui.jobs.filter((j) => !j.ended), job];
  drawActivity();
  return job;
}

const listen = (job) => (event) => {
  job.resumes = event.type === "waiting" ? Date.now() + event.ms : 0;
  if (event.type === "trying") {
    job.round = event.round;
    job.keyMasked = event.keyMasked || "";
    job.current = job.tries.find((t) => t.model === event.model);
    if (!job.current) job.tries.push(job.current = { model: event.model });
    Object.assign(job.current, { state: "working", message: "", google: "", keyMasked: event.keyMasked || "" });
  } else if (event.type !== "waiting") {
    Object.assign(job.current, { state: event.type, message: event.busy ? "Google's servers are too busy." : event.message, google: event.google });
    if (event.discarded) throwAway(job.title, event.model, event.message, event.discarded);
  }
  drawActivity();
  if (ui.provider === "gemini") drawKeyPanel();
};

function endJob(job, result) {
  Object.assign(job, { ended: Date.now(), resumes: 0, result });
  drawActivity();
}

function throwAway(title, model, why, reply) {
  ui.thrownAway.push({ title, model, why: why.replace(/ Try again\.$/, ""), reply });
}

const clock = (job) => {
  const s = job.resumes ? Math.max(0, Math.ceil((job.resumes - Date.now()) / 1000)) : Math.floor(((job.ended || Date.now()) - job.started) / 1000);
  return `${job.resumes ? "Next try in " : ""}${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const STATES = { working: "Working now", failed: "Did not work", answered: "Answered" };

function activityPanel() {
  const row = (job, model) => {
    const t = job.tries.find((x) => x.model === model), state = t?.state ?? "unused";
    return h("li", { class: state }, h("strong", {}, model), h("span", {}, t ? STATES[state] : job.ended ? "Not needed" : "Next if needed", t?.message && `: ${t.message.replace(/ Try again\.$/, "")}`), t?.google && h("span", { class: "google" }, `Google's error: ${t.google}`));
  };
  return h("section", { id: "activity", "aria-label": "What the AI is doing", hidden: !ui.jobs.length && !ui.thrownAway.length },
    ui.jobs.map((job) => h("div", { class: "job" },
      h("div", { class: "row" }, h("p", { role: "status" }, h("strong", {}, job.title), job.ended ? ` ${job.result}` : job.resumes ? " No model could answer yet. Waiting, then trying again by itself." : job.round > 1 ? ` Try ${job.round}.` : ""), h("span", { class: "clock", "aria-hidden": "true" }, clock(job))),
      !job.ended && h("div", { class: "bar", "aria-hidden": "true" }),
      h("ol", { class: "models" }, activeProvider().models.map((m) => row(job, m))))),
    ui.thrownAway.length > 0 && h("details", { id: "thrownAway" }, h("summary", {}, `AI replies that were thrown away (${ui.thrownAway.length})`),
      h("p", { class: "hint" }, "None of this was used."),
      ui.thrownAway.map((x) => h("div", { class: "answer" }, h("p", {}, h("strong", {}, x.title), ` ${x.model ? x.model + ". " : ""}${x.why}`), h("pre", { tabindex: "0" }, x.reply)))));
}

function drawActivity() {
  const old = document.getElementById("activity"), open = old.querySelector("details")?.open, next = activityPanel();
  if (open) next.querySelector("details").open = true;
  old.replaceWith(next);
}

setInterval(() => {
  const clocks = document.querySelectorAll("#activity .clock");
  ui.jobs.forEach((job, i) => { if (!job.ended && clocks[i]) clocks[i].textContent = clock(job); });
  if (ui.provider === "gemini") {
    const keys = geminiPool.getKeys();
    const badges = document.querySelectorAll("#keyDetails .key-status");
    if (badges.length && keys.some((k) => k.status === "cooling")) {
      keys.forEach((k, i) => {
        if (badges[i]) {
          const st = keyStatusLabel(k);
          badges[i].textContent = st.text;
          badges[i].className = `key-status ${st.cls}`;
        }
      });
    }
  }
}, 1000);

// ---------- asking the AI ----------

const message = (error) => (error instanceof AiError ? error.message : "Something went wrong. Try again.");

function facts() {
  return {
    outcome: state.outcome, what_the_ai_makes: state.work,
    links: state.links.split(/\s+/).filter((l) => /^https?:\/\//i.test(l)),
    answers: state.answers.map(({ question, answer }) => ({ question, answer })),
    rules: state.rules.map(({ id, text, status, concern }) => ({ id, text, status, ...(concern ? { concern_already_raised: concern } : {}) })),
    ...(state.projectFiles.length ? { project_summary: summarizeProjectFiles(state.projectFiles) } : {}),
  };
}

async function nextQuestion() {
  if (ui.asking || !hasActiveKey()) return render();
  Object.assign(ui, { asking: true, error: "" });
  state.question = null;
  render();
  const job = startJob("Choosing the next question.");
  try {
    const reply = await ask("next", facts(), state.material, activeKeyArg(), instruction, undefined, listen(job), ui.provider, BASE);
    endJob(job, reply.rules.length ? `Done. New rules suggested: ${reply.rules.length}.` : "Done.");
    Object.assign(state, { question: reply.question, topics: reply.topics, done: reply.done || !reply.question, answer: "" });
    for (const r of reply.rules) propose(state, r.text, r.from);
    ui.error = reply.linksUnread ? `${activeProvider().name} could not open your links. Paste the important parts as an answer, or add them as files.` : "";
  } catch (error) {
    endJob(job, "Stopped.");
    failed(error, "error");
  }
  ui.asking = false;
  render();
  work();
}

function failed(error, place) {
  ui[place] = message(error);
  if (error.badKey && ui.provider !== "gemini") { const key = ui.key; dropKey(); ui.keyDraft = key; ui.keyNote = badKey(message(error)); }
}

// One request at a time, because the free tier limits how fast they can go.
async function work() {
  if (ui.working || !hasActiveKey()) return;
  ui.working = true;
  ui.workError = "";
  for (;;) {
    const waiting = state.rules.find((r) => r.status === "accepted" && r.enforcementState === "waiting");
    const batch = waiting ? [waiting] : state.rules.filter((r) => r.status === "draft" && r.analysisState === "waiting").slice(0, 3);
    if (!batch.length || !hasActiveKey()) break;
    const sent = batch.map(({ id, text }) => ({ id, text }));
    for (const r of batch) r[waiting ? "enforcementState" : "analysisState"] = "busy";
    render();
    let reply = null;
    const job = startJob(waiting ? "Looking for a way to check an accepted rule." : `Challenging ${sent.length === 1 ? "1 rule" : sent.length + " rules"}.`);
    try {
      reply = await ask(waiting ? "enforce" : "analyze", waiting ? { ...facts(), rules: undefined, accepted_rule: sent[0].text } : { ...facts(), rules_to_analyze: sent }, state.material, activeKeyArg(), instruction, undefined, listen(job), ui.provider, BASE);
      endJob(job, "Done.");
      if (!waiting) state.outcomeQuestion = reply.outcome_question ?? "";
    } catch (error) {
      endJob(job, "Stopped.");
      failed(error, "workError");
    }
    for (const { id, text } of sent) {
      const part = waiting ? reply : reply?.results.find((x) => x.id === id) ?? null;
      const used = (waiting ? attachEnforcement : attachAnalysis)(state, id, text, part);
      if (part && !used) throwAway(job.title, job.current.model, `You changed or decided this rule before the answer came: ${text}`, JSON.stringify(part, null, 2));
    }
    for (const extra of waiting || !reply ? [] : reply.results.filter((x) => !sent.some((r) => r.id === x.id))) throwAway(job.title, job.current.model, "It answered about a rule it was not asked about.", JSON.stringify(extra, null, 2));
    render();
  }
  ui.working = false;
  render();
}

function act(change) {
  change();
  render();
  work();
}

// ---------- step 1: the project ----------

function projectStep() {
  const applyExample = (ex) => {
    state.name = ex.name;
    state.outcome = ex.outcome;
    state.work = ex.work;
    render();
  };
  return h("section", {}, heading("Your project"),
    h("div", { class: "examples", role: "group", "aria-label": "Example projects" },
      h("span", { class: "label" }, "Try an example:"),
      EXAMPLES.map((ex) => button(ex.label, () => applyExample(ex), { class: "example" }))),
    box("outcome", "What must be true when this project is done?", state.outcome, (v) => { const had = state.outcome.trim(); state.outcome = v; Boolean(had) === Boolean(v.trim()) ? drawOutput() : render(); }, { rows: 3, placeholder: "e.g., Every page has accessible alt text, unit tests pass, and no secrets or unverified claims are committed." }),
    box("work", "What will the AI make or do?", state.work, (v) => { state.work = v; drawOutput(); }, { rows: 3, placeholder: "e.g., Edit React/TypeScript files in app/, Python scripts in src/, or Markdown docs in posts/." }),
    box("links", "Links to read, one per line (optional)", state.links, (v) => { state.links = v; }, { rows: 2, placeholder: "Paste one web address per line (style guide, API spec, docs)" }),
    h("p", { class: "label" }, "Files about the project (optional)"),
    h("p", { class: "hint" }, "Anything that shows how it should be: style guides, schemas, sample files, past work you liked or rejected."),
    h("div", { class: "row" },
      h("label", { class: "button", for: "files" }, "Add files"),
      h("input", { id: "files", type: "file", multiple: true, class: "hidden", onchange: (e) => addFiles([...e.target.files]) }),
      h("label", { class: "button", for: "projectFolder" }, "Import project folder"),
      h("input", { id: "projectFolder", type: "file", webkitdirectory: true, multiple: true, class: "hidden", onchange: (e) => importProjectFolder([...e.target.files]) })),
    state.projectFiles.length > 0 && h("p", { class: "hint" }, `Imported ${state.projectFiles.length} project file(s) for AI context and pre-download testing. `, button("Clear folder", () => { state.projectFiles = []; ui.folderNote = ""; render(); })),
    ui.folderNote && h("p", { class: "hint" }, ui.folderNote),
    state.material.length > 0 && h("ul", { class: "plain" }, state.material.map((m, i) => h("li", {}, h("span", {}, m.name), button("Remove", () => { state.material.splice(i, 1); render(); }, { "aria-label": `Remove ${m.name}` })))),
    ui.fileNote && h("p", { class: "problem", role: "alert" }, ui.fileNote),
    h("div", { class: "row" },
      button(hasActiveKey() ? "Continue to AI interview" : "Write rules directly", () => { if (hasActiveKey()) { go(1); } else { go(2); } }, { class: "primary", id: "continue", disabled: !state.outcome.trim() }),
      !hasActiveKey() && button("Use AI interview instead", () => { const d = document.getElementById("keyDetails"); if (d) { d.open = true; d.scrollIntoView({ block: "nearest" }); } document.getElementById("key")?.focus(); }, { disabled: !state.outcome.trim() })));
}

async function addFiles(files) {
  const refused = [];
  let used = state.material.reduce((n, m) => n + m.size, 0);
  for (const file of files) {
    const type = DOCUMENTS[file.name.split(".").pop().toLowerCase()] ?? file.type;
    const kind = Object.values(DOCUMENTS).includes(type) ? "document" : /^(image|audio|video)\/(?!svg)/.exec(type)?.[1] ?? "text";
    if (used + file.size > MAX_FILES) { refused.push(`${file.name} is too large. All files together can be ${MAX_FILES / 1e6} MB.`); continue; }
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (kind === "text" && bytes.includes(0)) { refused.push(`${file.name} is a kind of file the AI cannot read.`); continue; }
    used += file.size;
    state.material.push({ name: file.name, size: file.size, kind, ...(kind === "text" ? { text: new TextDecoder().decode(bytes) } : { type, data: await base64(file) }) });
  }
  ui.fileNote = refused.join(" ");
  render();
}


const SKIP_FOLDER_SEGMENTS = new Set(["node_modules", ".git", ".next", ".venv", "venv", "__pycache__", "dist", "build"]);
async function importProjectFolder(files) {
  const loaded = [];
  let bytesUsed = 0, skipped = 0;
  for (const file of files) {
    const rel = (file.webkitRelativePath || file.name).replace(/^[^/]+\//, "");
    const parts = rel.split("/");
    if (parts.some((p) => SKIP_FOLDER_SEGMENTS.has(p))) { skipped++; continue; }
    if (file.size > 250_000 || bytesUsed + file.size > 4_000_000) { skipped++; continue; }
    const buf = new Uint8Array(await file.arrayBuffer());
    if (buf.includes(0)) { skipped++; continue; }
    bytesUsed += file.size;
    loaded.push({ path: rel, size: file.size, text: new TextDecoder().decode(buf) });
  }
  state.projectFiles = loaded;
  ui.folderNote = skipped ? `Skipped ${skipped} binary, ignored, or large file(s).` : "";
  render();
}

const base64 = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(",") + 1));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});

// ---------- step 2: questions ----------

function questionStep() {
  const q = state.question;
  const record = (answer) => { state.answers.push({ question: q.text, answer }); state.done = false; nextQuestion(); };
  const named = (status) => state.topics.filter((t) => t.status === status).map((t) => TOPICS[t.topic]).join(", ");
  return h("section", {}, heading("Questions"),
    !hasActiveKey() && h("p", {}, `Add your ${activeProvider().name} key below and the AI will start asking. Without it, you can still write rules yourself in step 3.`),
    ui.asking && h("p", { role: "status" }, "The AI is reading what you gave it. The next question appears here."),
    ui.error && h("p", { class: "problem", role: "alert" }, ui.error),
    hasActiveKey() && !ui.asking && !q && !state.done && h("div", { class: "row" }, button("Try again", nextQuestion, { class: "primary" })),
    q && [
      box("answer", q.text, state.answer, (v) => { state.answer = v; }, { rows: 4, hint: q.why }),
      q.examples.length > 0 && h("div", { class: "row", role: "group", "aria-label": "Example answers" }, q.examples.map((x) => button(x, () => { state.answer = x; render(); document.getElementById("answer").focus(); }, { class: "example" }))),
      h("div", { class: "row" }, button("Answer", () => { if (state.answer.trim()) record(state.answer.trim()); else document.getElementById("answer").focus(); }, { class: "primary" }), button("Skip", () => record("The person skipped this question."))),
    ],
    state.done && !ui.asking && [h("p", { role: "status" }, "The AI has no more questions that would change the rules."), h("div", { class: "row" }, button("Go to rules", () => go(2), { class: "primary" }))],
    state.topics.length > 0 && h("p", { class: "hint" }, named("covered") && `Covered: ${named("covered")}. `, named("open") && `Still open: ${named("open")}.`),
    state.answers.length > 0 && h("details", { id: "answers" }, h("summary", {}, `Your answers (${state.answers.length})`),
      state.answers.map((a, i) => h("div", { class: "answer" }, h("p", {}, h("strong", {}, a.question)), h("p", {}, a.answer),
        h("div", { class: "row" },
          button("Edit", () => { state.answers.splice(i, 1); Object.assign(state, { question: { text: a.question, why: "", examples: [] }, answer: a.answer, done: false }); render(); document.getElementById("answer").focus(); }, { disabled: ui.asking }),
          button("Delete", () => { state.answers.splice(i, 1); render(); }, { disabled: ui.asking }))))));
}

// ---------- step 3: rules ----------

function rulesStep() {
  const deleted = state.rules.filter((r) => r.status === "deleted"), live = state.rules.filter((r) => r.status !== "deleted");
  const add = () => { if (propose(state, state.newRule, "You wrote it")) { state.newRule = ""; act(() => {}); } };
  return h("section", {}, heading("Rules"),
    h("p", {}, "Nothing goes into the files until you accept it. Start blank or mix optional starter packs:"),
    h("div", { class: "examples", role: "group", "aria-label": "Optional starter packs" },
      h("span", { class: "label" }, "Add starter pack:"),
      Object.values(STARTER_PACKS).map((pack) =>
        button(`+ ${pack.name}`, () => {
          const added = applyStarterPack(state, pack.id);
          ui.importNote = { ok: true, text: added ? `Added ${added} rule(s) from the ${pack.name} starter pack.` : `${pack.name} starter pack rules are already added.` };
          render();
        }, { class: "example", title: pack.description }))),
    ui.workError && h("p", { class: "problem", role: "alert" }, ui.workError),
    state.outcomeQuestion && [
      box("outcomeReply", state.outcomeQuestion, state.outcomeReply, (v) => { state.outcomeReply = v; }, { rows: 2, hint: "The AI needs this to judge the rules." }),
      h("div", { class: "row" }, button("Answer", () => { if (state.outcomeReply.trim()) act(() => {
        state.answers.push({ question: state.outcomeQuestion, answer: state.outcomeReply.trim() });
        Object.assign(state, { outcomeQuestion: "", outcomeReply: "" });
        for (const r of state.rules) if (r.status === "draft") Object.assign(r, { analysis: null, analysisState: "waiting" });
      }); }))],
    !live.length && h("p", {}, "No rules yet. They appear here as you answer questions."),
    live.map(ruleCard),
    box("newRule", "Write a rule yourself", state.newRule, (v) => { state.newRule = v; }, { rows: 2, placeholder: "e.g., Every image tag must include non-empty alt text, or never commit API keys." }),
    h("div", { class: "row" },
      button("Add rule", add, { class: "primary" }),
      button("Export rules.json", () => download(new Blob([exportRulesJson(state)], { type: "application/json" }), "rules.json"), { disabled: !accepted().length }),
      h("label", { class: "button", for: "importRules" }, "Import rules.json"),
      h("input", { id: "importRules", type: "file", accept: ".json,application/json", class: "hidden",
        onchange: async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          const res = importRulesJson(state, await f.text());
          ui.importNote = res.ok ? { ok: true, text: `Imported ${res.count} rule(s) from ${f.name}.` } : { ok: false, text: res.error };
          e.target.value = "";
          render();
        },
      })),
    ui.importNote && h("p", { class: ui.importNote.ok ? "hint" : "problem", role: ui.importNote.ok ? "status" : "alert" }, ui.importNote.text),
    deleted.length > 0 && h("details", { id: "deleted" }, h("summary", {}, `Deleted rules (${deleted.length})`),
      h("ul", { class: "plain" }, deleted.map((r) => h("li", {}, h("span", {}, r.text), button("Put back", () => act(() => restoreRule(state, r.id)), { "aria-label": `Put back: ${r.text}` }))))),
    h("div", { class: "row" }, button("Go to files", () => go(3), { class: "primary" })));
}

function ruleCard(rule) {
  const a = rule.analysis, draft = rule.status === "draft", editing = rule.id in ui.editing;
  const thinking = hasActiveKey() && ["waiting", "busy"].includes(rule.analysisState);
  const better = a?.suggestion.decision === "CHANGE" && a.suggestion.text.trim();
  return h("article", { class: draft ? "rule" : "rule accepted", "aria-label": rule.text },
    h("p", { class: "status" }, draft ? "Undecided" : "Accepted"),
    editing
      ? [box("edit-" + rule.id, "Edit the rule", ui.editing[rule.id], (v) => { ui.editing[rule.id] = v; }, { rows: 3 }),
        h("div", { class: "row" },
          button("Save", () => act(() => { editRule(state, rule.id, ui.editing[rule.id]); delete ui.editing[rule.id]; }), { class: "primary" }),
          button("Cancel", () => { delete ui.editing[rule.id]; render(); }))]
      : [h("h3", {}, rule.text), rule.from && h("p", { class: "hint" }, `From: ${rule.from}`)],
    draft && thinking && h("p", { role: "status" }, "The AI is challenging this rule. You can accept it now or skip AI review."),
    draft && rule.analysisState === "skipped" && !a && h("p", { class: "hint" }, "AI review skipped."),
    draft && !hasActiveKey() && !a && h("p", { class: "hint" }, "Not challenged by the AI, because there is no key."),
    draft && hasActiveKey() && rule.analysisState === "failed" && h("div", { class: "row" }, h("p", { class: "problem" }, "The AI could not challenge this rule."), button("Try again", () => act(() => { rule.analysisState = "waiting"; }))),
    draft && a && challenge(rule, a),
    !editing && h("div", { class: "row" },
      draft && better && button("Accept the AI's version", () => act(() => acceptRule(state, rule.id, true)), { class: "primary" }),
      draft && button(better ? "Accept mine as written" : "Accept", () => act(() => acceptRule(state, rule.id)), { class: better ? null : "primary" }),
      draft && thinking && button("Skip AI review", () => act(() => { rule.analysisState = "skipped"; })),
      button("Edit", () => { ui.editing[rule.id] = rule.text; render(); document.getElementById("edit-" + rule.id).focus(); }),
      button("Delete", () => act(() => deleteRule(state, rule.id)))),
    !draft && rule.edited && h("div", { class: "row" },
      h("p", { class: "hint" }, "Edited — still accepted and included in your files. Review its check below if the meaning changed."),
      hasActiveKey() && button("Re-check with AI", () => act(() => { rule.edited = false; rule.enforcement = null; rule.enforcementState = "waiting"; }))),
    rule.concern && h("p", {}, h("strong", {}, "The AI's concern, kept on record: "), rule.concern),
    !draft && enforcement(rule));
}

const VERDICTS = { YES: "Likely to help", NO: "Unlikely to help", UNKNOWN: "Not proven either way" };
const PROOF = { yes: "Confirmed.", no: "Not confirmed: the app could not find this.", unknown: "Not confirmed: it is in a file or link the app cannot search." };

function challenge(rule, a) {
  const points = (title, items) => items.length > 0 && [h("h4", {}, title), h("ul", {}, items.map((x) => h("li", {}, x)))];
  const replies = rule.replies, { points: proof, sources } = bibliography(a, facts().links);
  return h("div", { class: "challenge" },
    h("p", {}, h("strong", {}, `${VERDICTS[a.verdict]}. `), a.verdict_reason),
    a.suggestion.decision === "CHANGE" && a.suggestion.text.trim() && h("div", { class: "suggestion" }, h("p", {}, h("strong", {}, "The AI suggests: "), a.suggestion.text), a.suggestion.gives_up && h("p", { class: "hint" }, `What that gives up: ${a.suggestion.gives_up}`)),
    points("What could go wrong", a.consequences.filter((c) => !/^none found\.?$/i.test(c))),
    points("Gaps and conflicts", a.gaps.filter((c) => !/^none found\.?$/i.test(c))),
    proof.length > 0 && [h("h4", {}, "What this is based on"), h("ul", {}, proof.map((e) => h("li", {}, h("strong", {}, e.supports ? "For the rule: " : "Against the rule: "), e.text, e.number ? [" ", h("a", { href: `#source-${rule.id}-${e.number}` }, `[${e.number}]`)] : " (a guess, no source)")))],
    sources.length > 0 && [h("h4", {}, "Sources"), h("ol", { class: "sources" }, sources.map((s, i) => h("li", { id: `source-${rule.id}-${i + 1}` },
      s.url ? h("a", { href: s.url, target: "_blank", rel: "noopener noreferrer" }, s.where) : s.where || "Your project", s.quote && ` “${s.quote}”`, " ", h("span", { class: s.confirmed === "yes" ? "hint" : "problem" }, s.web && s.confirmed === "no" ? `Not confirmed: ${activeProvider().name} did not open this page.` : PROOF[s.confirmed]))))],
    a.questions.slice(0, 3).map((q, i) => box(`answer-${rule.id}-${i}`, q, replies[i] ?? "", (v) => { replies[i] = v; }, { rows: 2 })),
    a.questions.length > 0 && h("div", { class: "row" }, button("Answer and challenge again", () => {
      if (!replies.some((r) => r?.trim())) return;
      act(() => {
        a.questions.forEach((q, i) => { if (replies[i]?.trim()) state.answers.push({ question: q, answer: replies[i].trim() }); });
        Object.assign(rule, { analysis: null, analysisState: "waiting", replies: [] });
      });
    })),
    h("details", { id: "why-" + rule.id }, h("summary", {}, "Why it says that"),
      h("p", {}, h("strong", {}, "What the rule is for: "), a.purpose),
      h("p", {}, h("strong", {}, "What must be true for it to help: "), a.premise),
      h("p", {}, h("strong", {}, a.test.exact ? "A program can check this: " : "A person must judge this: "), a.test.explanation)));
}

const FINDS = {
  must_contain: "do not contain", must_contain_all: "do not contain all of", must_not_contain: "contain",
  must_match: "do not have text matching", must_not_match: "have text matching",
  max_count: "have too many matches of", only_allowed: "have anything outside this list",
  max_words: "have more words than", min_words: "have fewer words than",
  csv_required_columns: "are missing required CSV columns", json_required_keys: "are missing required JSON keys",
  img_alt_required: "have <img> or <Image> tags missing alt text",
};

const CHECK_TYPES = [
  ["must_not_contain", "Must not contain"],
  ["must_contain", "Must contain (any)"],
  ["must_contain_all", "Must contain (all)"],
  ["must_not_match", "Must not match regex"],
  ["must_match", "Must match regex"],
  ["max_count", "Max regex matches"],
  ["only_allowed", "Only allowed values"],
  ["max_words", "Max words"],
  ["min_words", "Min words"],
  ["csv_required_columns", "CSV columns"],
  ["json_required_keys", "JSON keys"],
  ["img_alt_required", "Image alt (<img>/<Image>)"],
];
const SCOPES = [
  ["whole_file", "Whole file"],
  ["first_heading", "First heading"],
  ["headings", "All headings"],
  ["frontmatter", "Frontmatter"],
  ["csv_header", "CSV header"],
];

function startManual(rule, kind) {
  if (kind === "permission") {
    ui.manual[rule.id] = { kind: "permission", mode: "deny", tools: "Bash(rm -rf *)", reason: "Manual tool permission", error: "" };
  } else {
    ui.manual[rule.id] = {
      kind: "check", type: "must_not_contain", files: "*.*", values: "", number: "10",
      look_in: "whole_file", scope: "whole_file", match: "each_file", case_sensitive: false, pass_example: "", fail_example: "", reason: "Manual automatic check", error: "",
    };
  }
  render();
}

function manualBuilder(rule) {
  const m = ui.manual[rule.id];
  if (!m) return null;
  const save = () => {
    let candidate;
    if (m.kind === "permission") {
      const tools = m.tools.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
      candidate = { kind: "permission", reason: m.reason || "Manual permission", check: null, permission: { mode: m.mode, tools } };
    } else {
      const files = m.files.split(/\n|,(?![^{]*\})/).map((s) => s.trim()).filter(Boolean);
      const values = /words|img_alt_required/.test(m.type) ? [] : m.values.split("\n").map((s) => s.trim()).filter(Boolean);
      const number = /words|count/.test(m.type) ? Number(m.number) : null;
      candidate = {
        kind: "check",
        reason: m.reason || "Manual automatic check",
        permission: null,
        check: {
          type: m.type, files, values, number: Number.isFinite(number) ? number : null,
          look_in: m.look_in, scope: m.scope || "whole_file", ...(m.match === "any_file" ? { match: "any_file" } : {}), case_sensitive: Boolean(m.case_sensitive),
          pass_example: m.pass_example, fail_example: m.fail_example,
        },
      };
    }
    const err = setManualEnforcement(state, rule.id, candidate);
    if (err) { m.error = err; render(); return; }
    delete ui.manual[rule.id];
    render();
  };
  return h("div", { class: "manual-builder" },
    h("p", {}, h("strong", {}, m.kind === "check" ? "Create an automatic check (no AI key needed)" : "Create a tool block or approval rule")),
    m.kind === "check" ? [
      h("div", { class: "row", role: "group", "aria-label": "Check type" },
        CHECK_TYPES.map(([id, label]) => button(label, () => { m.type = id; m.error = ""; render(); }, { class: m.type === id ? "primary" : null, "aria-pressed": String(m.type === id) }))),
      box("mfiles-" + rule.id, "Files to check (comma-separated globs)", m.files, (v) => { m.files = v; }, { placeholder: "e.g., *.tsx, *.html, src/**/*.py" }),
      !/words|img_alt_required/.test(m.type) && box("mvals-" + rule.id, /match|count/.test(m.type) ? "Regular expression pattern" : m.type === "only_allowed" ? "Line 1: regex to find values; next lines: allowed values" : m.type === "csv_required_columns" ? "Required CSV column names (one per line)" : m.type === "json_required_keys" ? "Required JSON dot-path keys (one per line)" : "Text values (one per line)", m.values, (v) => { m.values = v; }, { rows: 2 }),
      /words|count/.test(m.type) && box("mnum-" + rule.id, "Limit number", m.number, (v) => { m.number = v; }),
      h("div", { class: "row", role: "group", "aria-label": "Scope" },
        SCOPES.map(([id, label]) =>
          button(label, () => { m.scope = id; render(); }, { class: m.scope === id ? "primary" : null, "aria-pressed": String(m.scope === id) }))),
      h("div", { class: "row", role: "group", "aria-label": "How many files must meet this check" },
        [["each_file", "Every matching file"], ["any_file", "At least one matching file"]].map(([id, label]) =>
          button(label, () => { m.match = id; render(); }, { class: (m.match || "each_file") === id ? "primary" : null, "aria-pressed": String((m.match || "each_file") === id) }))),
      m.match === "any_file" && h("p", { class: "hint" }, "Passes when at least one matching file meets the check. Checked before finishing, not when a file is saved."),
      h("div", { class: "row", role: "group", "aria-label": "Options" },
        [["whole_file", "Raw text"], ["visible_text", "Visible text (HTML)"]].map(([id, label]) =>
          button(label, () => { m.look_in = id; render(); }, { class: m.look_in === id ? "primary" : null, "aria-pressed": String(m.look_in === id) })),
        button(m.case_sensitive ? "Case-sensitive: ON" : "Case-sensitive: OFF", () => { m.case_sensitive = !m.case_sensitive; render(); }, { class: m.case_sensitive ? "primary" : null, "aria-pressed": String(m.case_sensitive) })),
      box("mgood-" + rule.id, "Good example (must pass)", m.pass_example, (v) => { m.pass_example = v; }, { rows: 2 }),
      box("mbad-" + rule.id, "Bad example (must fail)", m.fail_example, (v) => { m.fail_example = v; }, { rows: 2 }),
    ] : [
      h("div", { class: "row", role: "group", "aria-label": "Permission mode" },
        [["deny", "Block (deny)"], ["ask", "Ask human first (ask)"]].map(([id, label]) =>
          button(label, () => { m.mode = id; render(); }, { class: m.mode === id ? "primary" : null, "aria-pressed": String(m.mode === id) }))),
      box("mtools-" + rule.id, "Tools to block or gate (comma-separated)", m.tools, (v) => { m.tools = v; }, { placeholder: "e.g., Bash(rm -rf *), WebFetch" }),
    ],
    m.error && h("p", { class: "problem", role: "alert" }, m.error),
    h("div", { class: "row" },
      button("Save and use", save, { class: "primary" }),
      button("Cancel", () => { delete ui.manual[rule.id]; render(); })));
}

function enforcement(rule) {
  if (ui.manual[rule.id]) return h("div", { class: "challenge" }, manualBuilder(rule));
  const e = rule.enforcement;
  const manualButtons = h("div", { class: "row" },
    button("Create check manually", () => startManual(rule, "check")),
    button("Add tool block", () => startManual(rule, "permission")));
  if (!e) {
    if (rule.enforcementState === "failed" && hasActiveKey()) return h("div", { class: "challenge" }, h("p", {}, "The AI could not build a check. You can retry or build one manually."), h("div", { class: "row" }, button("Try again", () => act(() => { rule.enforcementState = "waiting"; })), button("Create check manually", () => startManual(rule, "check")), button("Add tool block", () => startManual(rule, "permission"))));
    return h("div", { class: "challenge" }, h("p", { role: "status" }, hasActiveKey() ? "Working out whether a program can check this rule, or create one manually below." : "Judged by a person unless you add an automatic check or tool block below."), manualButtons);
  }
  if (e.kind === "command") return h("div", { class: "challenge" }, h("p", {}, h("strong", {}, "Must pass before finishing. "), "No file check: the project command checks enforce this rule before finishing."), manualButtons);
  if (e.kind === "person") return h("div", { class: "challenge" }, h("p", {}, h("strong", {}, "You judge this one. "), e.reason), manualButtons);
  const problem = enforcementProblem(e), change = (name) => (v) => { e.check[name] = v; e.approved = false; render(); };
  const c = e.check;
  return h("div", { class: "challenge" },
    c && e.kind === "check" && [
      h("p", {}, h("strong", {}, "Proposed check. "), isAnyFile(c)
        ? "Passes when at least one file matching " + c.files.join(", ") + " meets it. Checked before finishing, not when a file is saved."
        : `Refuses ${c.files.join(", ")} files that ${FINDS[c.type]} ${/words/.test(c.type) ? c.number : c.type === "max_count" ? `${c.values[0]} (limit ${c.number})` : (c.type === "only_allowed" ? c.values.slice(1) : c.values).join(", ")}.`),
      h("p", { class: "hint" }, "Tier: " + ({ blocked: "Blocked on save", finish: "Must pass before finishing", person: "Judged by a person" })[ruleTier(rule)] + "."),
      h("div", { class: "row", role: "group", "aria-label": "How many files must meet this check" },
        [["each_file", "Every matching file"], ["any_file", "At least one matching file"]].map(([id, label]) =>
          button(label, () => {
            if (id === "any_file") { c.match = "any_file"; if (c.scope === "any_file") c.scope = "whole_file"; }
            else { delete c.match; if (c.scope === "any_file") c.scope = "whole_file"; }
            render();
          }, { "aria-pressed": String(isAnyFile(c) === (id === "any_file")), class: isAnyFile(c) === (id === "any_file") ? "primary" : null }))),
      h("p", {}, e.reason),
      box("bad-" + rule.id, "It must refuse this", c.fail_example, change("fail_example"), { rows: 3 }),
      box("good-" + rule.id, "It must allow this", c.pass_example, change("pass_example"), { rows: 3 }),
    ],
    e.kind === "permission" && e.permission && [h("p", {}, h("strong", {}, e.permission.mode === "deny" ? "Proposed block: " : "Proposed “ask me first”: "), e.permission.tools.join(", ")), h("p", {}, e.reason)],
    problem ? h("p", { class: "problem", role: "alert" }, `${problem} It will not be used unless that is fixed.`) : e.kind === "check" && h("p", { role: "status" }, "Tested just now: it refuses the first and allows the second."),
    e.approved
      ? h("div", { class: "row" }, h("p", {}, h("strong", {}, "In use.")), button("Stop using it", () => act(() => decideEnforcement(state, rule.id, false))), button("Replace manually", () => startManual(rule, "check")))
      : h("div", { class: "row" }, button(e.kind === "check" ? "Use this check" : "Use this", () => act(() => decideEnforcement(state, rule.id, true)), { class: "primary", disabled: Boolean(problem) }), button("I'll judge it myself", () => act(() => decideEnforcement(state, rule.id, false)))));
}

// ---------- step 4 and the live files ----------

const accepted = () => state.rules.filter((r) => r.status === "accepted");

function filesStep() {
  const pending = accepted().filter((r) => r.enforcement && r.enforcement.kind !== "person" && !r.enforcement.approved).length;
  const ready = accepted().length > 0 && programs;
  const save = () => { download(zip(slug(state.name), makeFiles(state, programs)), slug(state.name) + ".zip"); ui.done = `Downloaded ${slug(state.name)}.zip.`; render(); };
  const copy = async () => {
    try { await navigator.clipboard.writeText(installMessage(state.name)); ui.done = "Install message copied."; } catch { ui.done = installMessage(state.name); }
    render();
  };
  return h("section", {}, heading("Files"),
    box("name", "Project name", state.name, (v) => { state.name = v; ui.done = ""; drawOutput(); }, { placeholder: "e.g., storefront-app" }),
    h("div", { class: "meta-grid" },
      box("metaVersion", "Rule set version", state.meta.version, (v) => { state.meta.version = v; drawOutput(); }, { placeholder: "1.0.0" }),
      box("metaOwner", "Owner", state.meta.owner, (v) => { state.meta.owner = v; drawOutput(); }, { placeholder: "e.g., Design Ops / Platform" }),
      box("metaApprover", "Approver", state.meta.approver, (v) => { state.meta.approver = v; drawOutput(); }, { placeholder: "e.g., Christopher Kenreigh" })),
    h("p", {}, `${accepted().length} accepted ${accepted().length === 1 ? "rule is" : "rules are"} in the files.`, undecided() > 0 && ` ${undecided()} undecided, so left out.`, pending > 0 && ` ${pending} proposed ${pending === 1 ? "check is" : "checks are"} waiting for you, so ${pending === 1 ? "that rule counts" : "those rules count"} as judged by you.`),
    !programs && h("p", { class: "problem", role: "alert" }, "The page did not load fully. Reload it before you download."),
    (() => {
      const report = testRulesAgainstFiles(state);
      return h("section", { class: "challenge", "aria-label": "Test rules against real files" },
        h("p", {}, h("strong", {}, "Pre-download check on real project files: "),
          report.totalFiles === 0
            ? "Import a project folder or text files in Step 1 to test your rules before downloading."
            : `Checked ${report.checkedFiles} of ${report.totalFiles} file(s) with ${report.activeChecks} active check(s): ${report.findings.length === 0 ? "0 issues found." : report.findings.length + " issue(s) found."}`),
        report.findings.length > 0 && h("ul", {}, report.findings.slice(0, 20).map((f) => h("li", {}, `${f.file}: ${f.problem} (${f.rule})`))));
    })(),
    box("cmdCheck", "Opt-in project test or linter command (optional)", ui.cmdText, (v) => { ui.cmdText = v; }, { placeholder: "e.g., pytest -q  or  npm run lint" }),
    h("div", { class: "row" },
      button("Add command check", () => {
        const parts = ui.cmdText.trim().split(/\s+/).filter(Boolean);
        if (!parts.length) return;
        state.commandChecks.push({ id: "cmd" + (state.commandChecks.length + 1), label: ui.cmdText.trim(), command: parts, enabled: true });
        ui.cmdText = "";
        render();
      })),
    state.commandChecks.length > 0 && h("ul", { class: "plain" }, state.commandChecks.map((c, i) =>
      h("li", {}, h("span", {}, `${c.label}: ${c.command.join(" ")}${c.enabled === false ? " (disabled)" : ""}`), button("Remove", () => { state.commandChecks.splice(i, 1); render(); })))),
    (() => {
      const s = enforcementSummary(state);
      return h("section", { class: "challenge", "aria-label": "Enforcement summary" },
        h("h3", {}, "What is prevented, detected, or left to people"),
        h("ul", { "aria-label": "Rules by tier" }, s.tierCounts.map((x) => h("li", {}, x))),
        h("p", {}, h("strong", {}, "Prevented before it happens")),
        h("ul", {}, s.prevented.map((x) => h("li", {}, x))),
        h("p", {}, h("strong", {}, "Detected before finishing & in CI")),
        h("ul", {}, s.detected.map((x) => h("li", {}, x))),
        h("p", {}, h("strong", {}, "Left to people")),
        h("ul", {}, s.people.map((x) => h("li", {}, x))));
    })(),
    h("div", { class: "row" }, button("Download files", save, { class: "primary", disabled: !ready }), button("Copy install message", copy, { disabled: !ready })),
    ui.done && h("p", { role: "status" }, ui.done),
    h("ol", {}, ["Download the files.", "Open your project in your agent.", "Copy the install message, paste it there and send it.", "Start a new chat in that project. The rules are on."].map((s) => h("li", {}, s))));
}

function outputPanel() {
  const files = makeFiles(state, programs ?? {});
  return h("aside", { id: "output", "aria-label": "Your files so far" }, h("h2", {}, "Your files so far"),
    h("div", { class: "row tabs", role: "group", "aria-label": "Files" }, Object.keys(files).map((name) => button(name, () => { ui.tab = name; render(); }, { id: "tab-" + name, "aria-pressed": String(name === ui.tab) }))),
    h("pre", { tabindex: "0", id: "preview" }, files[ui.tab]));
}

function drawOutput() { document.getElementById("output").replaceWith(outputPanel()); }

// ---------- start ----------

window.addEventListener("beforeunload", (e) => { if (state.outcome.trim() || state.rules.length) e.preventDefault(); });
render();
Promise.all(["analysis-instruction.txt", "check_rules.py", "install.py", "LICENSE"].map(async (name) => {
  const r = await fetch(BASE + "/" + name);
  if (!r.ok) throw new Error(name);
  return r.text();
})).then(([text, checker, installer, license]) => {
  instruction = text;
  programs = { "check_rules.py": checker, "install.py": installer, "LICENSE": license };
}).catch(() => {}).finally(render);
