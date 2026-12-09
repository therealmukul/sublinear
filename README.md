# Taskline

**A Linear-style issue tracker that lives in your Obsidian vault, built for humans and coding agents to share.**

You plan, triage and review in a fast, keyboard-driven board inside Obsidian. Claude Code, Codex and other
agents pick up, claim, work on and hand back the same issues through a CLI or an MCP server. Issues are
plain markdown files in your vault. Everything runs locally, with no server and no account.

---

## Install it by asking your coding agent

Open Claude Code or Codex (the CLI or the desktop app) and paste:

> Install Taskline from https://github.com/therealmukul/obsidian-taskline into my Obsidian vault and connect it
> to my coding agents. Follow the "Agent setup" section of its README exactly.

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
   - Restart any open Claude Code or Codex sessions so they load the MCP server and the instructions.
   - What setup changed (listed below).

**What `npm run setup` changes:**

| Where | What |
|---|---|
| `<vault>/.obsidian/plugins/taskline/` | The plugin files. Taskline is also added to `community-plugins.json`. |
| `<vault>/Taskline/` | The workspace: `taskline.json`, `issues/` and `projects/`. Nothing else in the vault is touched. |
| `~/.taskline/taskline.cjs`, `~/.local/bin/taskline` | The `taskline` CLI and a small launcher script on your PATH. |
| `~/.config/taskline/config.json` | Makes this vault the default workspace, so `taskline` works from any folder. |
| `~/.claude/skills/taskline/SKILL.md` | Teaches every Claude Code session the Taskline workflow. |
| `~/.codex/AGENTS.md` | Adds a marked Taskline section, so every Codex session knows the workflow. Re-running replaces only that section. |
| Claude Code and Codex MCP config | Registers the `taskline` MCP server through `claude mcp add -s user` and `codex mcp add`. The desktop apps share this config. |

To skip parts: `--no-mcp` skips MCP registration, and `--no-global` skips the skill and `AGENTS.md` changes.
To update later: `git pull && npm install && npm run setup -- --vault "<same path>"`.

---

## Using it

### In Obsidian

- **Views:** Inbox, My issues, Agents, Review, Active, Backlog, All, and one per project. Each shows as a
  **list** grouped by status, priority, assignee or project, or as a **board** you can drag cards across.
- **Issues:** Linear-style statuses (Backlog → Todo → In Progress → In Review → Done / Canceled) and
  priorities. Also labels, sub-issues that roll up into their parent's progress, *blocked by* dependencies,
  estimates, PR links, and branch names like `tl-12-fix-login-redirect`.
- **Detail panel:** edit any property inline. The description renders with live checkboxes, and the panel
  also shows comments and an activity log.
- **Quick add**, in the create modal, CLI and sub-issue inputs: `Fix login p1 #bug @claude +web ^TL-3 !TL-9 ~3`.
- **Keyboard:** `c` create · `j/k` move · `s` status · `p` priority · `a` assignee · `l` labels ·
  `i` assign to me · `d` delegate to agent · `0–4` priority · `r` rename · `v` list/board · `/` filter ·
  `↵` open note · `esc` close.
- **Embeds:** a `taskline` code block in any note renders a live issue list:
  ````markdown
  ```taskline
  title: My open bugs
  assignee: me
  label: bug
  ```
  ````
- Issue ids like `TL-12` in any note become clickable. *Create issue from selection* turns highlighted text
  into an issue that links back to the note.
- **Connect agents** (in the sidebar) does the same agent setup from inside Obsidian, and can link
  individual code repos.

### With your agents

Ask in plain language, for example *"pick up the next Taskline issue and work on it"*, *"file a bug for this"*,
or *"what's in my Taskline inbox?"*. The skill and MCP tools tell the agent how. The loop looks like this:

```bash
taskline status              # orient: counts, live claims, my issues, inbox
taskline inbox               # human feedback I haven't answered yet
taskline next --claim        # take the top unblocked Todo issue (a 30-minute lease)
taskline context TL-12       # full brief, including the content of [[linked notes]]
taskline note TL-12 "tests passing"     # progress notes show live in Obsidian
taskline check TL-12 2       # tick acceptance criterion #2
taskline done TL-12 --summary "what changed + how verified" --pr <url>   # → In Review
```

You review it in Obsidian. **Approve** moves it to Done. **Request changes** sends it back with a comment the
agent sees in `taskline inbox`.

**Why it suits agents:**
- **Leased claims:** parallel agents never take the same issue, and a crashed agent's claim expires.
- **`next`:** picks the highest-priority issue that's ready. It respects blockers, explicit assignment and
  sub-issues.
- **`context`:** hands over everything in one brief, including your spec notes from the vault.
- **Review handoff and inbox:** a real two-way loop between you and the agent.
- **Live presence:** issues an agent is working on pulse green, and the Agents dashboard shows lease
  countdowns and an activity feed.
- **Audit trail:** every change records who made it (`mukul` or `agent:claude`) inside the issue file.

### Working in code repos

When an agent works in a code repo instead of the vault, it still finds the default workspace through
`~/.config/taskline/config.json`. To file that repo's issues under its own project, link the repo. Either use
**Connect agents → Link a code repository** in Obsidian, or run this inside the repo:

```bash
taskline project add web --name "Web app" --repo .
taskline link --project web --skill --agents-md
```

**Codex note:** Codex's default sandbox only lets it write inside the current folder. From a code repo,
Codex should therefore use the MCP tools, which run outside the sandbox, rather than the `taskline` CLI. The
other option is to add your vault to `sandbox_workspace_write.writable_roots` in `~/.codex/config.toml`.

---

## Reference

### CLI

```
taskline status | inbox | projects | where
taskline ls [text] [--mine] [--status todo] [--label bug] [--parent TL-3] [--all]
taskline show TL-12 | context TL-12
taskline next [--claim] [--backlog]
taskline claim TL-12 [--minutes 60] [--force] | heartbeat TL-12 | release TL-12 [--status todo]
taskline note TL-12 "…" | check TL-12 <n|text> [--uncheck] | comment TL-12 "…"
taskline done TL-12 --summary "…" [--pr url] [--complete]
taskline create "Title p2 #bug" [-d desc|-] [--parent TL-3] [--blocked-by TL-9] [--assignee claude]
taskline update TL-12 [--status s] [--priority n] [--add-label l] [--pr url] [--append text] …
taskline project add <slug> --name <name> [--repo path]
taskline setup --vault <path> | link | init | skill | mcp | tools
```

Add `--json` to any command for structured output. Exit codes: `0` success, `2` usage error or not found,
`3` conflict (the issue is already claimed, or blocked).

**Actor (who made a change):** taken from `--as`, then `$TASKLINE_ACTOR`, then `.taskline.json`, then
automatic detection (`CLAUDECODE` → `agent:claude`, `CODEX_*` → `agent:codex`), then `$USER`. Over MCP,
it comes from the client's name.

**Workspace lookup:** `--dir`, then `$TASKLINE_DIR`, then `.taskline.json` in the current folder or a
parent, then a `Taskline/` folder in the current folder or a parent, then `~/.config/taskline/config.json`.

### MCP tools

`taskline_status`, `taskline_list`, `taskline_show`, `taskline_context`, `taskline_next`, `taskline_create`,
`taskline_update`, `taskline_comment`, `taskline_note`, `taskline_claim`, `taskline_heartbeat`,
`taskline_release`, `taskline_check`, `taskline_done`, `taskline_inbox`, `taskline_projects`.

The server has no dependencies (JSON-RPC over stdio) and re-reads the files on every call, so it always
sees edits made in Obsidian.

### File format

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

- 2026-12-08T10:00:00.000Z · agent:claude · Claimed (lease 30m)
```

You can edit these files by hand or with any tool. Unknown frontmatter keys are kept. Statuses, labels,
agents, the issue key and the lease length are configured in `Taskline/taskline.json`.

### Uninstall

Disable Taskline in Obsidian, then:

```bash
rm -rf "<vault>/.obsidian/plugins/taskline" ~/.taskline ~/.local/bin/taskline ~/.config/taskline ~/.claude/skills/taskline
claude mcp remove taskline -s user; codex mcp remove taskline
```

Also delete the section between the `<!-- taskline -->` markers in `~/.codex/AGENTS.md`. Your issues stay in
`<vault>/Taskline/` until you delete that folder.

## Development

```bash
npm run dev        # watch build (plugin + CLI + MCP)
npm run build && npm test
```

```
src/core/     model, markdown format, store (pure TS)
src/agent/    node fs, workspace discovery, shared tool registry, repo linking, machine setup
src/cli/      taskline CLI           src/mcp/      MCP stdio server
src/plugin/   Obsidian plugin        scripts/      setup + install-plugin
skills/       Claude Code skill
```

MIT licensed.
