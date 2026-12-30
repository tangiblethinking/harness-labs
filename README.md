# Harness Wizard & Engineering Design Patterns

Create and install enforceable rules and automated guardrails for **any** project's AI agent — web apps, APIs, Python data pipelines, documentation sites, or brand-content repositories.

## What you enter and what you get

1. **Describe your project:** State what must be true when the work is done, what the AI will build or edit, and any reference links or files.
2. **Build and approve rules:** Write rules directly without an API key, or connect an optional AI key to run a guided interview that challenges each rule and proposes checks.
3. **Download and install the harness ZIP:**
   - `AGENTS.md` — plain-language rules for any AI agent (Claude Code, Codex, Cursor, etc.)
   - `rules.json` — structured rules and automated check definitions
   - `settings.json` — Claude Code hook and tool-permission configuration
   - `check_rules.py` — dependency-free Python checker (`PreToolUse`, `Stop`, `--all`, `--self-test`)
   - `install.py` — safe installer that merges hooks and permissions into an existing project
   - `LICENSE` — Apache-2.0 license notice

## Run locally

```bash
git clone https://github.com/tangiblethinking/harness-labs.git
cd harness-labs
python3 app.py
# Open http://127.0.0.1:8000/
```

To build the static output into `public/`:

```bash
python3 -m harnesslab.site
```

## Run the tests

```bash
python3 -m unittest discover -s tests -v
node --test tests/app.test.mjs
```

## Companion Labs (ch01–ch10)

The original 10 dependency-free Python labs from *Harness Engineering: Design Patterns for Securing Long-Horizon Multi-Agent AI Systems* are included under `chapters/` and served at `/labs`:

```bash
python3 -m harnesslab.cli list
python3 -m harnesslab.cli run all
```

## License & Credits

Licensed under the [Apache License 2.0](LICENSE).

- Original book & companion labs: **Ken Huang, Chris Hughes, and Rob van der Veer** (*Harness Engineering: Design Patterns for Securing Long-Horizon Multi-Agent AI Systems*, Packt Publishing — `PacktPublishing/Harness-Engineering-Design-Patterns`).
- Wizard foundation: adapted from `PlexusworldwideUX/HarnessEngineering`.
