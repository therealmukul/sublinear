# Taskline

**A personal work manager for developers, in your Obsidian vault, that your AI agents can use too.**

If you're juggling several projects and workstreams at work — a migration, on-call, reviews, hiring, a
roadmap item or two — Taskline keeps all of it in one place, planned week by week. Each task is a markdown
file in your vault. Claude Code and Codex can read and update the same tasks: plan your week, capture things
you mention, write your standup, or take a task off your hands. Everything is local. No server, no account.

---

## Install it by asking your coding agent

Open Claude Code or Codex (the CLI or the desktop app) and paste:

> Install Taskline from https://github.com/therealmukul/obsidian-taskline into my Obsidian vault and connect it
> to my AI agents. Follow the "Agent setup" section of its README exactly.

That's it. The agent clones the repo, asks which vault to use if you have more than one, and runs one setup
command. Then it tells you to restart Obsidian.

Prefer to do it yourself? It's the same three commands:

```bash
git clone https://github.com/therealmukul/obsidian-taskline ~/obsidian-taskline
cd ~/obsidian-taskline && npm install
npm run setup -- --vault ~/path/to/your/vault
```

---

## Agent setup

*These steps are written for a coding agent installing Taskline for its user. Run them in order. Every step
is safe to re-run: setup is idempotent and never deletes notes.*

**Requirements:** Node.js 18 or newer, git, and the Obsidian desktop app with the target vault opened at
least once. Check with `node --version`. If Node is missing, stop and tell the user.

1. **Get the code.** If `~/obsidian-taskline` already exists, run `git -C ~/obsidian-taskline pull`.
   Otherwise:
   ```bash
   git clone https://github.com/therealmukul/obsidian-taskline ~/obsidian-taskline
   ```
2. **Install dependencies:**
   ```bash
   cd ~/obsidian-taskline && npm install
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
   cd "/absolute/path/to/vault" && taskline where && taskline status
   ```
   `taskline where` should print `workspace: <vault>/Taskline`. If the shell can't find `taskline`, use
   `node ~/.taskline/taskline.cjs` instead and tell the user to add `~/.local/bin` to their PATH.
6. **Tell the user**, briefly:
   - Restart Obsidian. If Taskline doesn't show up, go to Settings → Community plugins → *Turn on community
     plugins*, then enable **Taskline**.
   - Open it from the ✓ ribbon icon, or with Cmd/Ctrl+P → *Taskline: Open*.
   - Restart any open Claude Code or Codex sessions, and quit and reopen the Claude desktop app, so they load
     the MCP server and the instructions.
   - What setup changed (listed below).
   - Offer to set up their workstreams and projects now: ask what areas they own and what they're working
     on, then create them with `taskline workstream add` and `taskline project add` (see "Getting started").

**What `npm run setup` changes:**

| Where | What |
|---|---|
| `<vault>/.obsidian/plugins/taskline/` | The plugin files. Taskline is also added to `community-plugins.json`. |
| `<vault>/Taskline/` | The workspace: `taskline.json`, `issues/`, `projects/` and `workstreams/` (plus `reports/` once you write one). Nothing else in the vault is touched. |
| `~/.taskline/taskline.cjs`, `~/.local/bin/taskline` | The `taskline` CLI and a small launcher script on your PATH. |
| `~/.config/taskline/config.json` | Makes this vault the default workspace, so `taskline` works from any folder. |
| `~/.claude/skills/taskline/SKILL.md` | Teaches every Claude Code session where your work lives and how to use it. |
| `~/.codex/AGENTS.md` | Adds a marked Taskline section so every Codex session knows too. Re-running replaces only that section. |
| Claude Code and Codex MCP config | Registers the `taskline` MCP server through `claude mcp add -s user` and `codex mcp add`. The desktop apps share this config. |
| Claude desktop app (regular chat) | Adds `taskline` to `mcpServers` in `claude_desktop_config.json`, keeping everything else in that file. The original is saved once as `claude_desktop_config.json.taskline-backup`. |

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
> of March) and helping with hiring. Set those up in Taskline, then add what I just listed as tasks.

Or do it yourself, in Obsidian (the **+** next to *Workstreams* in the sidebar) or with the CLI:

```bash
taskline workstream add "Payments platform" --slug payments
taskline project add "Stripe v3 migration" --ws payments --target 2026-03-31
taskline create "Write the cutover plan p1 +stripe-v3-migration due:fri cycle:this"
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
- **Inbox** and **Review:** comments waiting for you and work your agents handed back.
- **List or board** in every view, grouped by status, priority, workstream, project, due date or assignee.
- **Detail panel:** edit everything inline — project, week, due date, links (tickets, PRs, docs, threads),
  checklist, sub-issues, blockers, comments and the activity log.
- **Quick add** in the create modal: `Review RFC p2 #review +payments due:thu cycle:this`.
- **Keyboard:** `c` create · `j/k` move · `w` plan this week · `n` next week · `u` due date · `s` status ·
  `p` priority · `l` labels · `a` assignee · `d` delegate to an agent · `0–4` priority · `r` rename ·
  `v` list/board · `/` filter · `↵` open note · `esc` close.
- **Reports:** *Taskline: Write standup note* and *Write weekly report note* create a markdown note in
  `Taskline/reports/` from your actual activity. The *This week* view has a button too.
- **Embeds:** a `taskline` code block in any note (your daily note, a weekly review) renders a live list:
  ````markdown
  ```taskline
  title: Due this week
  due: eow
  ```
  ````
  Filters: `workstream`, `project`, `cycle` (`this`, `next`), `due` (on or before), `status`, `assignee`,
  `label`, `priority`, `text`, `limit`.
- Issue ids like `TL-12` in any note become links. *Create issue from selection* turns highlighted text into
  an issue that links back to the note, which is handy for meeting notes.

### With your agents

This works in Claude Code, Codex and the regular Claude desktop chat — you can run Taskline entirely from your
agent and open Obsidian only when you want the visual board. Ask in plain language. Some things that work well:

- *"What's on my plate this week? Anything overdue?"*
- *"Plan my week. Pull in what's due and what carried over, keep it realistic."*
- *"Add a task to review Priya's design doc by Thursday, under payments."*
- *"Push TL-14 and TL-15 to next week."*
- *"Write my standup."* · *"Draft my weekly update for my manager, grouped by project."*
- *"Take TL-21: draft the rollout announcement as a note in the vault."*

When an agent does a task for you, it claims it (so other agents leave it alone), posts progress notes you see
live, puts its output in a vault note, and hands the issue back **In Review** with a summary. You approve it,
or request changes with a comment the agent picks up from `taskline inbox`. Every change records who made it
(`mukul` or `agent:claude`) in the issue file.

**Codex note:** Codex's default sandbox only lets it write inside the folder it was started in. Start Codex in
your vault, use the MCP tools (which run outside the sandbox), or add your vault to
`sandbox_workspace_write.writable_roots` in `~/.codex/config.toml`.

---

## Reference

### CLI

```
taskline status | projects [--all] | inbox | where
taskline ls [text] [--ws w] [--project p] [--cycle this] [--due-before fri] [--status s] [--mine] [--all]
taskline show TL-12 | context TL-12
taskline create "Title p2 +project due:fri cycle:this" [-d desc|-] [--ws w] [--link url] [--parent TL-3]
taskline update TL-12 [--due d|''] [--cycle c|''] [--project p] [--ws w] [--status s] [--link url] [--append text] …
taskline week [this|next|2026-W50]
taskline plan TL-4 TL-9 [--cycle next] [--due fri]
taskline report [--standup] [--since 7d] [--ws w]
taskline workstream add "<name>" [--slug s] [-d desc]
taskline project add "<name>" [--slug s] [--ws w] [--target date] [-d desc]
taskline next [--claim] [--ws w] | claim TL-12 | heartbeat TL-12 | release TL-12
taskline note TL-12 "…" | check TL-12 <n|text> | comment TL-12 "…"
taskline done TL-12 --summary "…" [--link url] [--complete]
taskline setup --vault <path> | init | skill | mcp | tools
```

Dates: `today`, `tomorrow`, `fri`, `next mon`, `+3d`, `+2w`, `eow`, `eom`, `12/15`, `2026-12-15`.
Weeks: `this`, `next`, `last`, `+2`, `2026-W50`. Add `--json` to any command for structured output. Exit codes:
`0` success, `2` usage error or not found, `3` conflict (already claimed, or blocked).

**Actor (who made a change):** `--as`, then `$TASKLINE_ACTOR`, then automatic detection (`CLAUDECODE` →
`agent:claude`, `CODEX_*` → `agent:codex`), then `$USER`. Over MCP, it comes from the client's name.

**Workspace lookup:** `--dir`, then `$TASKLINE_DIR`, then a `Taskline/` folder in the current folder or a
parent, then `~/.config/taskline/config.json` (written by setup, so it works from anywhere).

### MCP tools

`taskline_status`, `taskline_projects`, `taskline_list`, `taskline_show`, `taskline_context`, `taskline_week`,
`taskline_plan`, `taskline_report`, `taskline_create`, `taskline_update`, `taskline_add_project`,
`taskline_comment`, `taskline_note`, `taskline_next`, `taskline_claim`, `taskline_heartbeat`,
`taskline_release`, `taskline_check`, `taskline_done`, `taskline_inbox`.

The server has no dependencies (JSON-RPC over stdio) and re-reads the files on every call, so it always sees
edits made in Obsidian.

### File format

```markdown
---
id: TL-12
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

Projects (`Taskline/projects/<slug>.md`) have `name`, `status`, `workstream`, `target` and `links`;
workstreams (`Taskline/workstreams/<slug>.md`) have `name` and `status`. The body of each is its description,
which agents read as background. You can edit any of these files by hand; unknown frontmatter keys are kept.
Statuses, labels, agents, the issue key and the lease length are configured in `Taskline/taskline.json`.

### Uninstall

Disable Taskline in Obsidian, then:

```bash
rm -rf "<vault>/.obsidian/plugins/taskline" ~/.taskline ~/.local/bin/taskline ~/.config/taskline ~/.claude/skills/taskline
claude mcp remove taskline -s user; codex mcp remove taskline
```

Remove the `taskline` entry under `mcpServers` in the Claude desktop app's `claude_desktop_config.json` (or restore
`claude_desktop_config.json.taskline-backup` if you haven't changed anything since).

Also delete the section between the `<!-- taskline -->` markers in `~/.codex/AGENTS.md`. Your issues stay in
`<vault>/Taskline/` until you delete that folder.

## Development

```bash
npm run dev        # watch build (plugin + CLI + MCP)
npm run build && npm test
```

```
src/core/     model, markdown format, store, dates, reports (pure TS)
src/agent/    node fs, workspace discovery, shared tool registry, machine setup
src/cli/      taskline CLI           src/mcp/      MCP stdio server
src/plugin/   Obsidian plugin        scripts/      setup + install-plugin
skills/       Claude Code skill
```

MIT licensed.
