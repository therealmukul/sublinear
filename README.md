# Sublinear

**A personal work manager for developers, in your Obsidian vault, that your AI agents can use too.**

If you're juggling several projects and workstreams at work — a migration, on-call, reviews, hiring, a
roadmap item or two — Sublinear keeps all of it in one place, planned week by week. Each task is a markdown
file in your vault. Claude Code and Codex can read and update the same tasks: plan your week, capture things
you mention, write your standup, or take a task off your hands. Everything is local. No server, no account.

---

## Install it by asking your coding agent

Open Claude Code or Codex (the CLI or the desktop app) and paste:

> Install Sublinear from https://github.com/therealmukul/sublinear into my Obsidian vault and connect it
> to my AI agents. Follow the "Agent setup" section of its README exactly.

That's it. The agent clones the repo, asks which vault to use if you have more than one, and runs one setup
command. Then it tells you to restart Obsidian.

Prefer to do it yourself? It's the same three commands:

```bash
git clone https://github.com/therealmukul/sublinear ~/sublinear
cd ~/sublinear && npm install
npm run setup -- --vault ~/path/to/your/vault
```

---

## Agent setup

*These steps are written for a coding agent installing Sublinear for its user. Run them in order. Every step
is safe to re-run: setup is idempotent and never deletes notes.*

**Requirements:** Node.js 18 or newer, git, and the Obsidian desktop app with the target vault opened at
least once. Check with `node --version`. If Node is missing, stop and tell the user.

1. **Get the code.** If `~/sublinear` already exists, run `git -C ~/sublinear pull`.
   Otherwise:
   ```bash
   git clone https://github.com/therealmukul/sublinear ~/sublinear
   ```
2. **Install dependencies:**
   ```bash
   cd ~/sublinear && npm install
   ```
3. **Choose the vault.** If the user already named a vault, use that path. Otherwise list the vaults Obsidian
   knows about:
   ```bash
   npm run setup -- --list
   ```
   With exactly one vault, use it. With several, **ask the user which one** and show them the list. Don't guess.
4. **Run setup** with that path (quote it, since vault paths often contain spaces):
   ```bash
   npm run setup -- --vault "/absolute/path/to/vault"
   ```
   The command prints a checklist. Every line should start with `✓`. A `–` next to an MCP client means that
   CLI isn't installed, which is fine. A `✗` is a real failure: show the user that line.
5. **Verify** from inside the vault folder:
   ```bash
   cd "/absolute/path/to/vault" && sublinear where && sublinear status
   ```
   `sublinear where` should print `workspace: <vault>/Sublinear`. If the shell can't find `sublinear`, use
   `node ~/.sublinear/sublinear.cjs` instead and tell the user to add `~/.local/bin` to their PATH.
6. **Tell the user**, briefly:
   - Restart Obsidian. If Sublinear doesn't show up, go to Settings → Community plugins → *Turn on community
     plugins*, then enable **Sublinear**.
   - Open it from the ✓ ribbon icon, or with Cmd/Ctrl+P → *Sublinear: Open*.
   - Restart any open Claude Code or Codex sessions, and quit and reopen the Claude desktop app, so they load
     the MCP server and the instructions.
   - What setup changed (listed below).
   - Offer to set up their workstreams and projects now: ask what areas they own and what they're working
     on, then create them with `sublinear workstream add` and `sublinear project add` (see "Getting started").

**What `npm run setup` changes:**

| Where | What |
|---|---|
| `<vault>/.obsidian/plugins/sublinear/` | The plugin files. Sublinear is also added to `community-plugins.json`. |
| `<vault>/Sublinear/` | The workspace: `sublinear.json`, `issues/`, `projects/` and `workstreams/` (plus `reports/` once you write one). Nothing else in the vault is touched. |
| `~/.sublinear/sublinear.cjs`, `~/.local/bin/sublinear` | The `sublinear` CLI and a small launcher script on your PATH. |
| `~/.config/sublinear/config.json` | Makes this vault the default workspace, so `sublinear` works from any folder. |
| `~/.claude/skills/sublinear/SKILL.md` | Teaches every Claude Code session where your work lives and how to use it. |
| `~/.codex/AGENTS.md` | Adds a marked Sublinear section so every Codex session knows too. Re-running replaces only that section. |
| Claude Code and Codex MCP config | Registers the `sublinear` MCP server through `claude mcp add -s user` and `codex mcp add`. The desktop apps share this config. |
| Claude desktop app (regular chat) | Adds `sublinear` to `mcpServers` in `claude_desktop_config.json`, keeping everything else in that file. The original is saved once as `claude_desktop_config.json.sublinear-backup`. |

To skip parts: `--no-mcp` skips MCP registration, and `--no-global` skips the skill and `AGENTS.md` changes.
To update later: `git pull && npm install && npm run setup -- --vault "<same path>"`.

---

## How it's organised

| | What it is | Example |
|---|---|---|
| **Workstream** | An ongoing area you're responsible for. No end date. | Payments platform, On-call, Hiring, Team & process |
| **Project** | A finite effort with a target date, usually inside a workstream. | Migrate billing to Stripe v3 (target Mar 31) |
| **Issue** | A unit of work, under a project or directly under a workstream. | Review Priya's RFC — due Thu, planned this week |

Issues move through **Backlog → Todo → In Progress → In Review → Done**. Any issue can be planned into a
**week** (an ISO week like `2026-W50`) and given a **due date**. Those two are separate on purpose: the week is
when you intend to do it, the due date is when it has to be done.

### Getting started

Tell your agent what you work on and let it set things up:

> I own the payments platform and I'm on the on-call rotation. I'm leading the Stripe v3 migration (due end
> of March) and helping with hiring. Set those up in Sublinear, then add what I just listed as tasks.

Or do it yourself, in Obsidian (the **+** next to *Workstreams* in the sidebar) or with the CLI:

```bash
sublinear workstream add "Payments platform" --slug payments
sublinear project add "Stripe v3 migration" --ws payments --target 2026-03-31
sublinear create "Write the cutover plan p1 +stripe-v3-migration due:fri cycle:this"
```

---

## Using it

### In Obsidian

- **Today:** what's in progress, due today or overdue.
- **This week:** everything planned for the week, with progress, a one-click *Carry over unfinished* from
  last week, and arrows to plan next week.
- **Upcoming:** the next two weeks of due dates, day by day.
- **Workstreams and projects** in the sidebar as a tree. A workstream page shows its projects with progress
  bars and target dates; a project page shows its issues.
- **Context:** every project and workstream page has a *Context* panel, a free space for anything related:
  Google Docs and Sheets, Figma files, tickets, runbooks, dashboards, Slack threads, meeting notes, decisions,
  snippets. Add a link (it shows up as *Google Sheet*, *GitHub PR* and so on) or a note with the buttons, or
  just paste or drop a URL or some text onto the panel. *Edit* opens the note, where everything under
  `## Context` is yours to write freely. Agents read it as background for every issue in that project or
  workstream.
- **Inbox** and **Review:** comments waiting for you and work your agents handed back.
- **List or board** in every view, grouped by status, priority, workstream, project, due date or assignee.
- **Detail panel:** edit everything inline — project, week, due date, links (tickets, PRs, docs, threads),
  checklist, sub-issues, blockers, comments and the activity log.
- **Quick add** in the create modal: `Review RFC p2 #review +payments due:thu cycle:this`.
- **Keyboard:** `c` create · `j/k` move · `w` plan this week · `n` next week · `u` due date · `s` status ·
  `p` priority · `l` labels · `a` assignee · `d` delegate to an agent · `0–4` priority · `r` rename ·
  `v` list/board · `/` filter · `↵` open note · `esc` close.
- **Reports:** *Sublinear: Write standup note* and *Write weekly report note* create a markdown note in
  `Sublinear/reports/` from your actual activity. The *This week* view has a button too.
- **Embeds:** a `sublinear` code block in any note (your daily note, a weekly review) renders a live list:
  ````markdown
  ```sublinear
  title: Due this week
  due: eow
  ```
  ````
  Filters: `workstream`, `project`, `cycle` (`this`, `next`), `due` (on or before), `status`, `assignee`,
  `label`, `priority`, `text`, `limit`.
- Issue ids like `SL-12` in any note become links. *Create issue from selection* turns highlighted text into
  an issue that links back to the note, which is handy for meeting notes.

### With your agents

This works in Claude Code, Codex and the regular Claude desktop chat — you can run Sublinear entirely from your
agent and open Obsidian only when you want the visual board. Ask in plain language. Some things that work well:

- *"What's on my plate this week? Anything overdue?"*
- *"Plan my week. Pull in what's due and what carried over, keep it realistic."*
- *"Add a task to review Priya's design doc by Thursday, under payments."*
- *"Push SL-14 and SL-15 to next week."*
- *"Write my standup."* · *"Draft my weekly update for my manager, grouped by project."*
- *"Take SL-21: draft the rollout announcement as a note in the vault."*
- *"Save this sheet to the Stripe project: https://docs.google.com/spreadsheets/…"* · *"Note on the Stripe
  project that we decided to dual-write for two weeks."* · *"What do we have on the Stripe project?"* ·
  *"Add the pager dashboard to my on-call workstream."*

When an agent does a task for you, it claims it (so other agents leave it alone), posts progress notes you see
live, puts its output in a vault note, and hands the issue back **In Review** with a summary. You approve it,
or request changes with a comment the agent picks up from `sublinear inbox`. Every change records who made it
(`mukul` or `agent:claude`) in the issue file.

**Codex note:** Codex's default sandbox only lets it write inside the folder it was started in. Start Codex in
your vault, use the MCP tools (which run outside the sandbox), or add your vault to
`sandbox_workspace_write.writable_roots` in `~/.codex/config.toml`.

---

## Reference

### CLI

```
sublinear status | projects [--all] | inbox | where
sublinear ls [text] [--ws w] [--project p] [--cycle this] [--due-before fri] [--status s] [--mine] [--all]
sublinear show SL-12 | context SL-12
sublinear create "Title p2 +project due:fri cycle:this" [-d desc|-] [--ws w] [--link url] [--parent SL-3]
sublinear update SL-12 [--due d|''] [--cycle c|''] [--project p] [--ws w] [--status s] [--link url] [--append text] …
sublinear week [this|next|2026-W50]
sublinear plan SL-4 SL-9 [--cycle next] [--due fri]
sublinear report [--standup] [--since 7d] [--ws w]
sublinear workstream add "<name>" [--slug s] [-d desc]
sublinear project add "<name>" [--slug s] [--ws w] [--target date] [-d desc]
sublinear project|workstream show <slug> [--full] [--limit n] | note <slug> "text"|- | link <slug> <url> [--title t] | unlink <slug> <url>
sublinear next [--claim] [--ws w] | claim SL-12 | heartbeat SL-12 | release SL-12
sublinear note SL-12 "…" | check SL-12 <n|text> | comment SL-12 "…"
sublinear done SL-12 --summary "…" [--link url] [--complete]
sublinear setup --vault <path> | init | skill | mcp | tools
```

`project show` / `workstream show` give the description, links, context notes and a line per open issue. `--full`
adds every issue, closed ones included, with its description, checklist, dependencies and last few comments (up to
50 issues, open first; change with `--limit`).

Dates: `today`, `tomorrow`, `fri`, `next mon`, `+3d`, `+2w`, `eow`, `eom`, `12/15`, `2026-12-15`.
Weeks: `this`, `next`, `last`, `+2`, `2026-W50`. Add `--json` to any command for structured output. Exit codes:
`0` success, `2` usage error or not found, `3` conflict (already claimed, or blocked).

**Actor (who made a change):** `--as`, then `$SUBLINEAR_ACTOR`, then automatic detection (`CLAUDECODE` →
`agent:claude`, `CODEX_*` → `agent:codex`), then `$USER`. Over MCP, it comes from the client's name.

**Workspace lookup:** `--dir`, then `$SUBLINEAR_DIR`, then a `Sublinear/` folder in the current folder or a
parent, then `~/.config/sublinear/config.json` (written by setup, so it works from anywhere).

### MCP tools

`sublinear_status`, `sublinear_projects`, `sublinear_list`, `sublinear_show`, `sublinear_context`, `sublinear_week`,
`sublinear_plan`, `sublinear_report`, `sublinear_create`, `sublinear_update`, `sublinear_add_project`,
`sublinear_comment`, `sublinear_note`, `sublinear_next`, `sublinear_claim`, `sublinear_heartbeat`,
`sublinear_release`, `sublinear_check`, `sublinear_done`, `sublinear_inbox`, `sublinear_project`,
`sublinear_workstream`, `sublinear_add_context`.

The server has no dependencies (JSON-RPC over stdio) and re-reads the files on every call, so it always sees
edits made in Obsidian.

### File format

```markdown
---
id: SL-12
title: Write the cutover plan
status: In Progress
priority: 1
assignee: mukul
labels: [docs]
project: stripe-v3
cycle: 2026-W50
due: 2026-12-11
links: [https://jira.example.com/PAY-311]
created: 2026-12-08T09:00:00.000Z
updated: 2026-12-08T10:00:00.000Z
---
# Write the cutover plan

Builds on [[Stripe v3 notes]].

- [x] Current state
- [ ] Rollout steps

## Comments

### agent:claude · 2026-12-08T10:20:00.000Z
Drafted the rollout section in [[Stripe v3 cutover]].

## Activity

- 2026-12-08T10:00:00.000Z · mukul · Cycle: none → 2026-W50
```

Projects (`Sublinear/projects/<slug>.md`) have `name`, `status`, `workstream`, `target` and `links`;
workstreams (`Sublinear/workstreams/<slug>.md`) have `name`, `status` and `links`. The body of each is its
description, which agents read as background, followed by a `## Context` section, its free-form context space.
`links` can be bare URLs or titled markdown links:

```markdown
---
name: Stripe v3 migration
status: active
workstream: payments
target: 2027-03-31
links: ["[Cutover plan](https://docs.google.com/document/d/…)", https://jira.example.com/PAY-300]
---
# Stripe v3 migration

Move billing to Stripe v3 without double-charging anyone.

## Context

Anything goes here: paste notes, snippets, [[links]] to other notes.

### 2026-12-10 · mukul
Decided: dual-write for two weeks.
```
 You can edit any of these files by hand; unknown frontmatter keys are kept.
Statuses, labels, agents, the issue key and the lease length are configured in `Sublinear/sublinear.json`.

### Uninstall

Disable Sublinear in Obsidian, then:

```bash
rm -rf "<vault>/.obsidian/plugins/sublinear" ~/.sublinear ~/.local/bin/sublinear ~/.config/sublinear ~/.claude/skills/sublinear
claude mcp remove sublinear -s user; codex mcp remove sublinear
```

Remove the `sublinear` entry under `mcpServers` in the Claude desktop app's `claude_desktop_config.json` (or restore
`claude_desktop_config.json.sublinear-backup` if you haven't changed anything since).

Also delete the section between the `<!-- sublinear -->` markers in `~/.codex/AGENTS.md`. Your issues stay in
`<vault>/Sublinear/` until you delete that folder.

## Development

```bash
npm run dev        # watch build (plugin + CLI + MCP)
npm run build && npm test
```

```
src/core/     model, markdown format, store, dates, reports (pure TS)
src/agent/    node fs, workspace discovery, shared tool registry, machine setup
src/cli/      sublinear CLI           src/mcp/      MCP stdio server
src/plugin/   Obsidian plugin        scripts/      setup + install-plugin
skills/       Claude Code skill
```

MIT licensed.
