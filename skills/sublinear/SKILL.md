---
name: sublinear
description: Use Sublinear, the user's personal work manager (all their tasks across workstreams and projects, stored as markdown in their Obsidian vault). Use whenever the user asks what's on their plate, what to work on, about their week, deadlines or priorities; asks to capture/track/plan/reschedule a task; wants a standup, status update or weekly report; mentions a Sublinear id like SL-12; or asks you to do one of their tasks.
---

# Sublinear

Sublinear is where the user tracks **all** their work as a developer — across
several workstreams and projects at once. It lives in their Obsidian vault as
markdown; you use the `sublinear_*` MCP tools or the `sublinear` CLI (same
behaviour, same names). The user sees every change live in Obsidian.

## How their work is organised

- **Workstream** — an ongoing area of responsibility, no end date
  ("Payments platform", "On-call", "Hiring", "Team & process").
- **Project** — a finite effort with a target date, usually inside a
  workstream ("Migrate billing to Stripe v3").
- **Issue** — a unit of work. Filed under a project or directly under a
  workstream. Can be planned into a **week** (cycle, e.g. `2026-W50`) and
  have a **due date**. Has a status: Backlog → Todo → In Progress → In Review → Done.

Each project and workstream also has a **context space**: links (Google Docs,
Sheets, tickets, runbooks, dashboards, Slack threads) and free-form notes the
user dumps there. Read it with `sublinear project show <slug>` or
`sublinear workstream show <slug>` before planning or doing work there (issue
briefs from `sublinear context` include both). Add `--full` (MCP: `full: true`)
when you need the whole picture in one call, e.g. "catch me up on the Stripe
project" or a project status write-up; it caps at 50 issues (`--limit n`).

Run `sublinear projects` before filing anything so you use real slugs. If
something clearly belongs to a new project or workstream, ask before creating one.

## Common requests

```bash
# "What's on my plate?" / "What should I focus on?"
sublinear status                    # this week, due within 3 days / overdue, inbox
sublinear ls --due-before fri       # anything due by Friday
sublinear ls --ws payments          # one workstream

# "Add a task…" — capture with project, due date and week when you know them
sublinear create "Review Priya's RFC p2 +payments due:thu cycle:this" -d "Link: https://…"
sublinear create "Fix flaky deploy check" --project ci-hardening --due +3d --link https://github.com/…

# "Plan my week" / "push that to next week"
sublinear week                      # planned, carried over, due-but-unplanned, done
sublinear plan SL-4 SL-9 --cycle this
sublinear plan SL-12 --cycle next --due "next wed"

# "Write my standup" / "weekly update for my manager"
sublinear report --standup          # done / doing / next / blocked since yesterday
sublinear report --since 7d         # grouped by workstream → project
sublinear report --since 7d --ws payments

# "Save this doc / note for the Stripe project" — the context space
sublinear project show stripe-v3                     # description, links, notes, open issues
sublinear project show stripe-v3 --full              # + every issue (closed too) with description & comments
sublinear project link stripe-v3 https://docs.google.com/… --title "Cutover plan"
sublinear project note stripe-v3 "Decided: dual-write for two weeks (from today's sync)"
sublinear project unlink stripe-v3 https://docs.google.com/…
sublinear workstream link oncall https://grafana… --title "Pager dashboard"   # same for workstreams
sublinear workstream note oncall "Escalate DB alerts to #sre-db"
```

When the user shares a doc, sheet or decision about a project or workstream,
offer to save it to that context space (the project if it's about one, else the
workstream). Keep notes short and factual; don't rewrite what's there.

Dates are forgiving: `today tomorrow fri "next mon" +3d +2w eow eom 12/15 2026-12-15`.
Weeks: `this next last +2 2026-W50`. Quick-add tokens work in titles:
`p1 #label @claude +project due:fri cycle:this ^SL-3 !SL-9`.

**Planning a week well:** start from `sublinear week` and `sublinear status`. Pull
in overdue and due-this-week items first, then carry-over, then priority. Keep it
realistic (roughly 5–10 items), tell the user what you planned and what you left
out, and don't move items they planned themselves without saying so.

**Reports:** `sublinear report` gives you an accurate markdown draft. Tighten the
wording, keep the issue ids, and don't invent progress that isn't in the tracker.

## Doing a task yourself

When the user asks you to do one of their tasks (draft a doc, research
something, prepare notes, write a script):

```bash
sublinear context SL-12          # full brief: project background, linked [[notes]], comments
sublinear claim SL-12            # lease (~30 min) so other agents skip it; moves to In Progress
sublinear note SL-12 "outline done, drafting section 2"
sublinear check SL-12 2          # tick checklist item 2
sublinear heartbeat SL-12        # on long tasks
sublinear done SL-12 --summary "Drafted [[Stripe v3 rollout plan]]; open questions at the bottom"
```

- Put written output in a vault note and `[[link]]` it in the summary, or attach
  URLs with `--link`.
- `done` moves the issue to **In Review** for the user. Use `--complete` only
  when they said to close it.
- If you're blocked or need a decision: `sublinear comment SL-12 "question…"` and stop.
- Found more work? `sublinear create "…" --parent SL-12` rather than expanding scope.
- `sublinear inbox` shows comments waiting for you; `sublinear next --claim` picks the
  best task the user delegated to you (`assignee: agent:<you>`).

## Rules

- File every new issue under the right project or workstream; ask if unsure.
- Don't mark someone else's issue Done, and don't delete files under `Sublinear/`.
- Prefer the CLI/MCP over editing the markdown by hand. If you do edit by hand,
  keep the YAML frontmatter valid.
- Add `--json` to any command for structured output.
