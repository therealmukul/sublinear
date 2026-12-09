# Taskline

**A Linear-style issue tracker that lives in your Obsidian vault, built for humans and coding agents to share.**

Issues are plain markdown files. You plan, triage, and review in a fast, keyboard-driven
Obsidian UI. Your coding agents (Claude Code, Codex, Cursor, and others) pick up, claim, work on, and hand
back the same issues through a CLI or an MCP server. Everything runs locally, with no
server and no account, and the data stays easy to diff in git.

```
┌──────────── Obsidian ────────────┐          ┌──────── your code repo ────────┐
│  Inbox · My issues · Agents ⚡2  │          │  $ taskline next --claim        │
│  ◐ TL-12 Fix login redirect  🤖  │ ◀──────▶ │  Claimed TL-12 (lease 30m)      │
│  ○ TL-13 Rate limit /login       │  vault/  │  $ taskline context TL-12       │
│  ◕ TL-9  Token refresh   review  │ Taskline │  $ taskline done TL-12 --pr …   │
└──────────────────────────────────┘  *.md    └─────────────────────────────────┘
```

## Why agent-native?

Most trackers treat agents as an API client bolted on later. In Taskline, agents use the same workflow as people:

| | |
|---|---|
| **Claims with leases** | `taskline claim` takes a time-limited exclusive lease. Parallel agents never grab the same issue. If an agent crashes, its lease expires and the work frees up again. |
| **`next`** | One call returns the highest-priority unblocked, unclaimed issue for this agent. Explicit assignments come first. Parent issues wait until their sub-issues are done. |
| **`context`** | A single markdown brief with the description, acceptance criteria, parent, sub-issues, dependencies, all comments, recent activity, the working agreement, and **the contents of `[[linked notes]]` from your vault**. Your specs and design notes reach the agent automatically. |
| **Review handoff** | `taskline done --summary --pr` posts the summary, releases the claim, and moves the issue to **In Review**. You approve it or send it back from Obsidian. |
| **Inbox** | `taskline inbox` shows the agent every human comment it hasn't answered yet. In Obsidian, *your* inbox shows agent questions and the review queue. |
| **Live presence** | Issues claimed by an agent pulse green on the board. The Agents dashboard shows who is working on what, lease countdowns, progress notes, and a feed of agent activity. |
| **Delegate** | Press `d` or right-click → *Delegate to Claude*. Taskline assigns the issue and copies a ready-to-paste launch command (`cd repo && claude '…'`). |
| **Zero-config discovery** | *Link a code repository* writes `.taskline.json`, a Claude Code skill, and an `AGENTS.md` section, so any agent started in that repo already knows how to use the tracker. |
| **Truthful audit trail** | Every change is recorded with its author (`mukul` or `agent:claude`) in the issue's activity log, in the file itself. |

## Linear features in Obsidian

- **List view** grouped by status, priority, assignee, or project; **board view** with drag and drop.
- Linear's status icons (Backlog → Todo → In Progress → In Review → Done / Canceled) and priority levels (Urgent/High/Medium/Low).
- Sub-issues with progress roll-up, **blocked-by** dependencies, labels, projects, estimates, PR links, and Linear-style git branch names (`tl-12-fix-login-redirect`).
- **Issue detail panel** for editing every property inline, with a rendered description where checkboxes are live, comments, an activity timeline, and agent controls.
- **Quick-add syntax** in the create modal, the CLI, and sub-issue inputs: `Fix login p1 #bug @claude +web ^TL-3 !TL-9 ~3`.
- **Keyboard first**: `c` create · `j/k` move · `s` status · `p` priority · `a` assignee · `l` labels · `i` assign to me · `d` delegate to agent · `0-4` set priority · `r` rename · `v` list/board · `/` filter · `↵` open note · `esc` close.
- **Live embeds**: put a `taskline` code block in any note (daily notes, project briefs, sprint pages).
- Issue ids such as `TL-12` in any note become clickable links in reading view.
- *Create issue from selection* turns a highlighted line in any note into an issue that links back to the note.

````markdown
```taskline
title: My open bugs
assignee: me
label: bug
status: todo, in progress
limit: 10
```
````

## Install

### Plugin (from this repo)

```bash
npm install
npm run build
npm run install-plugin -- ~/path/to/your/vault --enable
```

Restart Obsidian (or toggle the plugin), click the ✓ ribbon icon, then **Create workspace**.
Taskline creates `Taskline/` in your vault with a few sample issues.

### Connect your agents

In Taskline's sidebar, click **Connect agents**:

1. **Install the `taskline` command.** The plugin carries its own copy of the CLI and writes it to `~/.taskline/`, adds a shim at `~/.local/bin/taskline`, and makes this vault the default workspace.
2. **Register the MCP server** (optional). Copy the one-liner:
   ```bash
   claude mcp add taskline -s user -- node ~/.taskline/taskline.cjs mcp
   ```
3. **Link a code repository.** This writes `.taskline.json` (the workspace path and default project), `.claude/skills/taskline/SKILL.md`, and an `AGENTS.md` section.

Then, inside the repo, say *"Pick up the next Taskline issue and work on it."*

You can also do all of this from a terminal:

```bash
node dist/taskline.cjs link --dir ~/vault/Taskline --project web --skill --agents-md
```

## CLI

```
taskline status                         orient: counts, live claims, your issues, inbox
taskline inbox                          comments awaiting your response
taskline ls [text] [--mine] [--status todo] [--label bug] [--all]
taskline show TL-12 | context TL-12
taskline next [--claim]                 best next issue for you
taskline claim TL-12 | heartbeat TL-12 | release TL-12 [--status todo]
taskline note TL-12 "tests green"       progress note
taskline check TL-12 2                  tick acceptance criterion #2
taskline comment TL-12 "question?"
taskline done TL-12 --summary "…" [--pr url] [--complete]
taskline create "Title p2 #bug" [-d desc|-] [--parent TL-3] [--blocked-by TL-9]
taskline update TL-12 --status review --add-label perf --pr url
taskline project add web --name "Web app" --repo ~/code/web
taskline mcp | tools | skill | link | init | where
```

Add `--json` to any command for structured output. Exit codes: `0` success, `2` usage or not found,
`3` conflict (the issue is already claimed or is blocked).

**Who am I?** The actor comes from `--as`, then `$TASKLINE_ACTOR`, then the `actor` field in `.taskline.json`, then automatic
detection (`CLAUDECODE` → `agent:claude`, `CODEX_*` → `agent:codex`, …). If none of those apply, it falls back to `$USER`. Over MCP, the actor
comes from the client's name.

**Where is the workspace?** Taskline checks `--dir`, then `$TASKLINE_DIR`, then `.taskline.json` in the current folder or any parent folder, then
a `Taskline/taskline.json` above the current folder, then `~/.config/taskline/config.json`.

## MCP tools

`taskline_status`, `taskline_list`, `taskline_show`, `taskline_context`, `taskline_next`, `taskline_create`,
`taskline_update`, `taskline_comment`, `taskline_note`, `taskline_claim`, `taskline_heartbeat`,
`taskline_release`, `taskline_check`, `taskline_done`, `taskline_inbox`, `taskline_projects`.

The server has no dependencies (JSON-RPC 2.0 over stdio) and reads the files from disk on every
call, so it always sees your latest edits in Obsidian.

## File format

```markdown
---
id: TL-12
title: Fix login redirect
status: In Progress
priority: 1
assignee: agent:claude
labels: [bug]
project: web
parent: TL-3
blocked_by: [TL-9]
branch: tl-12-fix-login-redirect
claimed_by: agent:claude
lease_until: 2026-12-08T10:30:00.000Z
created: 2026-12-08T09:00:00.000Z
updated: 2026-12-08T10:00:00.000Z
---
# Fix login redirect

Users land on /login again after signing in. See [[Auth Spec]].

- [x] Redirect to the original URL
- [ ] Preserve query params

## Comments

### mukul · 2026-12-08T09:10:00.000Z
Also check Safari.

## Activity

- 2026-12-08T09:00:00.000Z · mukul · Created issue
- 2026-12-08T10:00:00.000Z · agent:claude · Claimed (lease 30m)
```

You can edit these files by hand, in Obsidian, with `sed`, or from another tool. Unknown frontmatter
keys are kept. Statuses, labels, agents, the issue key, and the lease length live in `Taskline/taskline.json`.

## Development

```bash
npm run dev        # watch build (plugin + CLI + MCP)
npm test           # vitest: core store, markdown format, CLI and MCP end-to-end
npm run typecheck
```

```
src/core/     model, markdown format, store (pure TS, no Obsidian/Node deps)
src/agent/    node fs adapter, workspace discovery, shared tool registry, repo linking
src/cli/      taskline CLI
src/mcp/      MCP stdio server
src/plugin/   Obsidian plugin: view, detail panel, modals, embeds, settings
skills/       Claude Code skill shipped to linked repos
```

## License

MIT
