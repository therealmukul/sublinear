# Sublinear

**A personal work manager for developers, in your Obsidian vault, that your AI agents can use too.**

If you're juggling several things at work (a migration, on-call, reviews, hiring, a roadmap item or two),
Sublinear keeps all of it in one place, planned week by week. Each task is a markdown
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
   - Offer to set up their projects now: ask what areas they own and what they're working on, then create
     them with `sublinear project "<name>"` (see "Getting started").

**What `npm run setup` changes:**

| Where | What |
|---|---|
| `<vault>/.obsidian/plugins/sublinear/` | The plugin files. Sublinear is also added to `community-plugins.json`. |
| `<vault>/Sublinear/` | The workspace: `sublinear.json`, `issues/` and `projects/` (plus `reviewed.json` and `reports/` once you use them). Nothing else in the vault is touched. |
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

There are two things: **projects** and **issues**.

| | What it is | Example |
|---|---|---|
| **Project** | Anything work belongs to. Projects nest, so an ongoing area can hold finite efforts with a target date. Each has free-form **notes** and **links**. | Payments platform › Stripe v3 migration (target Mar 31) |
| **Issue** | A unit of work. Optionally in a project, planned into a **week**, due on a date, ★ important, or delegated to an agent. | Review Priya's RFC, due Thu, planned this week |

Issues move through **Todo → In Progress → In Review → Done** (or Canceled). An open issue with no week is in
the **backlog**. The week and the due date are separate on purpose: the week is when you intend to do it, the
due date is when it has to be done. There are no priorities, estimates, assignees or sub-issues: a ★ and a
checklist cover what those were used for.

### Getting started

The workspace starts empty. Tell your agent what you work on and let it set things up:

> I own the payments platform and I'm on the on-call rotation. I'm leading the Stripe v3 migration (due end
> of March) and helping with hiring. Set those up in Sublinear, then add what I just listed as tasks.

Or do it yourself, in Obsidian (the **+** next to *Projects* in the sidebar) or with the CLI:

```bash
sublinear project payments --name "Payments platform"
sublinear project stripe --name "Stripe v3 migration" --parent payments --target 2027-03-31
sublinear add "Write the cutover plan +stripe due:fri week:this !"
```

---

## Using it

### In Obsidian

The sidebar has five places and your projects:

- **Inbox:** work your agents handed back for review, questions they asked you, and what they're working on
  right now.
- **Activity:** everything people and agents did, across every issue and project, newest first. Each entry
  is tagged **Agent** or **Person**, and agent work is highlighted until you've reviewed it. *Needs review*
  lists only agent work you haven't looked at yet, grouped by issue or project, with comments and work
  summaries in full; mark each one reviewed, or all at once. *Everything* is the full timeline by day, filterable
  to agents or people. The sidebar count, the status bar and banners on issues and projects show how much
  agent work is waiting for you, so nothing an agent did goes unseen.
- **Week:** *Today* (in progress, due or overdue), *This week* (what you planned), *Due this week, not
  planned* (with *Plan all*), *Carried over* from earlier weeks (with *Move all to this week*), and *Done*.
  Arrows step to next week or back. *Standup* and *Weekly report* write a note from your actual activity.
- **Everything:** every issue across all projects, by status, with closed ones collapsed at the bottom. Todo
  is split into what's planned for a week and the **Backlog** (no week yet), so unplanned work lives here.
- **Color by project:** in every view except a project's own page (Inbox, Activity, Week, Everything),
  the **Color by project** button in the header gives each project's cards and rows their own colour. Every
  active or paused project gets a different colour, however many you have; done projects stay plain.
- **List or board:** every issue view (Week, Everything, Inbox, a project) can be shown as a list or as
  a kanban board with a column per status (Todo, In Progress, In Review, Done). Drag a card to another column to
  change its status. Switch with the toggle in the header or `v`; your choice is remembered.
- **Sidebar:** drag its right edge to make it wider or narrower (double-click the edge to reset). Click
  *Projects* to fold the whole list away, or the arrow beside a project to fold its sub-projects.
- **Projects:** a tree. A project page shows its target and progress, **link chips** (Google Docs and Sheets,
  Figma, tickets, PRs, Slack threads, each labelled by kind), its **notes**, cards for sub-projects, and its
  issues by status. Paste or drop a URL or some text onto the notes to save it; *Edit* opens the note itself.
  Agents read a project's notes and links (and its parents') as background for every issue in it.
- **Issue popover:** clicking an issue opens it in a card centred over the view (click outside or press `esc`
  to close; `j`/`k` move to the next issue). It shows only the properties that are set, as chips, plus *Add* for the rest. The description with
  live checkboxes, comments, and the activity log behind a toggle. Banners show when an agent is working on
  it, when it's delegated, or when it's waiting for your review (*Approve* / *Request changes*).
- **Back and forward:** moving between places, changing weeks, and opening an issue are recorded in the pane's
  history, so the mouse back/forward buttons, `⌘[` / `⌘]` (`Ctrl+Alt+←/→` on Windows and Linux) and the arrows in
  the tab header step through them like they do through notes. Back from an open issue closes it.
- **Quick add** in the create modal: `Review RFC #review +payments due:thu week:this !`.
- **Keyboard:** `c` create · `j/k` move · `w` this week / back to backlog · `n` next week · `b` back to backlog ·
  `u` due date · `i` important · `s` status · `p` project · `l` labels · `d` delegate to an agent ·
  `r` rename · `v` list/board · `/` filter · `↵` open note · `esc` close.
- **Embeds:** a `sublinear` code block in any note (your daily note, a weekly review) renders a live list:
  ````markdown
  ```sublinear
  title: Due this week
  due: eow
  ```
  ````
  Filters: `project` (includes sub-projects), `week` (`this`, `next`), `backlog: true`, `due` (on or before),
  `status`, `label`, `agent`, `important: true`, `text`, `limit`.
- Issue ids like `SL-12` in any note become links. *Create issue from selection* turns highlighted text into
  an issue that links back to the note, which is handy for meeting notes.

### With your agents

This works in Claude Code, Codex and the regular Claude desktop chat. You can run Sublinear entirely from your
agent and open Obsidian only when you want to look. Ask in plain language. Some things that work well:

- *"What's on my plate this week? Anything overdue?"*
- *"Plan my week. Pull in what's due and what carried over, keep it realistic."*
- *"Add a task to review Priya's design doc by Thursday, under payments."*
- *"Push SL-14 and SL-15 to next week."*
- *"Write my standup."* · *"Draft my weekly update for my manager, grouped by project."*
- *"Take SL-21: draft the rollout announcement as a note in the vault."*
- *"Save this sheet to the Stripe project: https://docs.google.com/spreadsheets/…"* · *"Note on the Stripe
  project that we decided to dual-write for two weeks."* · *"Catch me up on the Stripe project."*

When an agent does a task for you, it starts it (other agents then leave it alone for 30 minutes, renewed by
every change it makes), posts progress comments you see live, puts its output in a vault note, and hands the
issue back **In Review** with a summary. You approve it, or request changes with a comment the agent sees in
`sublinear status`. Every change records who made it (`mukul` or `agent:claude`) in the issue or project file.

**You stay in control.** Everything an agent does (status changes, comments, checklist ticks, links, project
notes) counts as *unreviewed* until you look at it in **Activity** and mark it reviewed (or run
`sublinear reviewed <ids|all>` in your own terminal). Agents can't mark their own work reviewed: the tools
refuse. Approving or sending back an issue in review also marks it reviewed.

To hand work to an agent, delegate it (`d` in Obsidian, `@claude` in quick add, or `--agent claude`). Obsidian
copies a launch command for a terminal, or a running agent picks it up with `sublinear start`.

**Codex note:** Codex's default sandbox only lets it write inside the folder it was started in. Start Codex in
your vault, use the MCP tools (which run outside the sandbox), or add your vault to
`sandbox_workspace_write.writable_roots` in `~/.codex/config.toml`.

---

## Reference

### CLI

```
sublinear status [next|2026-W50]          your week, overdue, review, inbox, agents at work, projects
sublinear projects [--all]
sublinear ls [text] [-p project] [--week this] [--backlog] [--due fri] [--status s] [--label l] [--agent a] [--important] [--all]
sublinear show SL-12 | show <project> [--full] [--limit n]
sublinear add "Title +project due:fri week:this #label ! @claude" [-d desc|-] [--link url]
sublinear set SL-4 SL-9 [--week w|''] [--due d|''] [--status s] [--project p] [--important|--unimportant]
              [--agent a|''] [--link url] [--unlink url] [--append text] [--check n|text] …
sublinear comment SL-12 "…"
sublinear project <name|slug> [--name n] [--parent p] [--target date] [--status active|paused|done]
              [--note text] [--notes text] [--link url [--title t]] [--unlink url]
sublinear start [SL-12] [-p project]      no id: the next issue delegated to you
sublinear done SL-12 [--summary "…"] [--link url] [--complete]
sublinear report [--standup] [--since 7d] [-p project]
sublinear activity [id|project] [--since 7d] [--unreviewed] [--agents|--people]
sublinear review                          agent work you haven't reviewed yet
sublinear reviewed <id|project…|all>      mark it reviewed (people only)
sublinear where | migrate | setup --vault <path> | init | skill | mcp | tools | call <tool> '<json>'
```

`show <project>` gives the notes, links and a line per open issue (sub-projects included). `--full` adds every
issue, closed ones included, with its description, checklist and last few comments (up to 50 issues, open
first; change with `--limit`). `set` takes several ids at once. `done` from an agent needs a summary and moves
the issue to In Review; from you it just marks it Done.

Dates: `today`, `tomorrow`, `fri`, `next mon`, `+3d`, `+2w`, `eow`, `eom`, `12/15`, `2026-12-15`.
Weeks: `this`, `next`, `last`, `+2`, `2026-W50`. Add `--json` to any command for structured output. Exit codes:
`0` success, `2` usage error or not found, `3` conflict (another agent is working on it).

**Actor (who made a change):** `--as`, then `$SUBLINEAR_ACTOR`, then automatic detection (`CLAUDECODE` →
`agent:claude`, `CODEX_*` → `agent:codex`), then `$USER`. Over MCP, it comes from the client's name.

**Workspace lookup:** `--dir`, then `$SUBLINEAR_DIR`, then a `Sublinear/` folder in the current folder or a
parent, then `~/.config/sublinear/config.json` (written by setup, so it works from anywhere).

### MCP tools

Eleven tools: `sublinear_status`, `sublinear_list`, `sublinear_get`, `sublinear_create`, `sublinear_update`,
`sublinear_comment`, `sublinear_start`, `sublinear_done`, `sublinear_report`, `sublinear_project`,
`sublinear_activity`.

The server has no dependencies (JSON-RPC over stdio) and re-reads the files on every call, so it always sees
edits made in Obsidian.

### File format

Only the properties that are set are written.

```markdown
---
id: SL-12
title: Write the cutover plan
status: In Progress
important: true
project: stripe
week: 2026-W50
due: 2026-12-11
labels: [docs]
agent: claude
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

- 2026-12-08T10:00:00.000Z · mukul · Week none → 2026-W50
```

Projects (`Sublinear/projects/<slug>.md`) have `name`, `status` (`active` is the default and isn't written;
`paused`, `done`), `parent`, `target` and `links`. Everything below the title is the project's notes, yours to
write freely; agents read it as background. Changes made through Sublinear (by you or an agent) are logged in a
`## Activity` list at the end, like issues. `links` can be bare URLs or titled markdown links:

```markdown
---
name: Stripe v3 migration
parent: payments
target: 2027-03-31
links: ["[Cutover plan](https://docs.google.com/document/d/…)", https://jira.example.com/PAY-300]
---
# Stripe v3 migration

Move billing to Stripe v3 without double-charging anyone.

### 2026-12-10 · mukul
Decided: dual-write for two weeks.
```

`Sublinear/reviewed.json` records when you last reviewed agent work on each issue and project.

You can edit any of these files by hand; unknown frontmatter keys are kept. Labels and agent launch commands
are configured in `Sublinear/sublinear.json`.

**Upgrading from an earlier version:** older files are read as they are. Workstreams become top-level projects,
priorities 1 and 2 become ★ important, `cycle` becomes `week`, Backlog becomes Todo with no week, and an
`agent:` assignee becomes `agent`. Each file is rewritten in the new shape the next time it changes, or all
at once with `sublinear migrate`.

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
