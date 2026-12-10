---
name: sublinear
description: Use Sublinear, the user's personal work manager (all their tasks across projects, planned week by week, stored as markdown in their Obsidian vault). Use whenever the user asks what's on their plate, what to work on, about their week or deadlines; asks to capture/track/plan/reschedule a task; wants a standup, status update or weekly report; shares a doc or decision about one of their projects; mentions a Sublinear id like SL-12; or asks you to do one of their tasks.
---

# Sublinear

Sublinear is where the user tracks **all** their work, across several projects
at once. It lives in their Obsidian vault as markdown. You use the
`sublinear_*` MCP tools or the `sublinear` CLI: same behaviour, same names.
The user sees every change live in Obsidian.

## The model (small on purpose)

- **Project**: anything the work belongs to. Projects nest: an ongoing area
  ("Payments platform") can hold finite efforts ("Stripe v3 migration", with a
  target date). Each project has **notes** (free-form markdown) and **links**
  (Google Docs, Sheets, tickets, dashboards, Slack threads).
- **Issue**: a unit of work. Optional: a project, a **week** it's planned for
  (`2026-W50`), a due date, labels, a ★ **important** flag, and an **agent**
  it's delegated to.
- **Status**: Todo → In Progress → In Review → Done (or Canceled). An open
  issue with no week is in the **backlog**. That's it: no priorities, estimates,
  assignees or sub-issues.

Run `sublinear projects` before filing anything so you use real slugs. If
something clearly belongs to a new project, ask before creating one.

## Common requests

```bash
# "What's on my plate?" / "Plan my week"
sublinear status                   # planned, carried over, due but unplanned, overdue, review, agents
sublinear status next              # next week
sublinear ls --due fri             # anything due by Friday
sublinear ls --backlog -p payments # unplanned work in a project (and its sub-projects)

# "Add a task…" (capture with project, due date and week when you know them)
sublinear add "Review Priya's RFC +payments due:thu week:this !" -d "Link: https://…"
sublinear add "Fix flaky deploy check" --project ci --due +3d --link https://github.com/…

# "Push that to next week" / "move these to this week"
sublinear set SL-4 SL-9 --week this
sublinear set SL-12 --week next --due "next wed"
sublinear set SL-7 --week ''       # back to the backlog

# "Write my standup" / "weekly update for my manager"
sublinear report --standup         # done / doing / next / at risk since yesterday
sublinear report --since 7d        # grouped by top-level project
sublinear report --since 7d -p payments

# Projects: notes and links
sublinear show stripe-v3           # notes, links, open issues
sublinear show stripe-v3 --full    # + every issue (closed too) with description and comments
sublinear project stripe-v3 --link https://docs.google.com/… --title "Cutover plan"
sublinear project stripe-v3 --note "Decided: dual-write for two weeks (from today's sync)"
sublinear project stripe-v3 --unlink https://docs.google.com/…
sublinear project "Stripe v3" --parent payments --target 2027-03-31   # create
```

When the user shares a doc, sheet or decision about a project, offer to save
it there (`--link` or `--note`). Notes are dated and appended; keep them short
and factual, and don't rewrite what's there. Use `show <project> --full`
(MCP: `full: true`) when you need the whole picture in one call, e.g. "catch me
up on Stripe" or a project status write-up; it caps at 50 issues (`--limit n`).

Dates are forgiving: `today tomorrow fri "next mon" +3d +2w eow eom 12/15 2026-12-15`.
Weeks: `this next last +2 2026-W50`. Quick-add tokens work in titles:
`+project due:fri week:this #label ! @claude`.

**Planning a week well:** start from `sublinear status`. Pull in overdue and
due-this-week items first, then carry-over, then important backlog items. Keep
it realistic (roughly 5 to 10 items), tell the user what you planned and what
you left out, and don't move items they planned themselves without saying so.

**Activity and review:** the user reviews everything agents do. `sublinear activity`
shows who did what across issues and projects (👤 people, 🤖 agents), and
`sublinear activity --unreviewed` (or `sublinear review`) lists agent work they
haven't looked at yet. Use it for "what did the agents do today?" or "catch me
up", and offer to walk them through unreviewed work item by item, with links to
the output. Never mark work reviewed yourself: only the user can, in Obsidian or
with `sublinear reviewed …` in their own terminal (the tools refuse agents).

**Reports:** `sublinear report` gives you an accurate markdown draft. Tighten
the wording, keep the issue ids, and don't invent progress that isn't in the tracker.

## Doing a task yourself

When the user asks you to do one of their tasks (draft a doc, research
something, prepare notes, write a script):

```bash
sublinear show SL-12             # full brief: project notes and links, linked [[notes]], comments
sublinear start SL-12            # In Progress; other agents leave it alone while you work
sublinear comment SL-12 "outline done, drafting section 2"
sublinear set SL-12 --check 2    # tick checklist item 2
sublinear done SL-12 --summary "Drafted [[Stripe v3 rollout plan]]; open questions at the bottom"
```

- `start` with no id picks the next issue the user delegated to you.
- Your claim lasts 30 minutes and every change you make renews it. On long
  tasks, post a progress comment now and then.
- Put written output in a vault note and `[[link]]` it in the summary, or attach
  URLs with `--link`.
- `done` moves the issue to **In Review** for the user. Use `--complete` only
  when they said to close it.
- Need a decision? `sublinear comment SL-12 "question…"` and stop. It shows up
  in the user's Inbox.
- Found more work? `sublinear add "…" +project` rather than expanding scope.
- `sublinear status` lists comments waiting for you under "Inbox".

## Rules

- File every new issue under the right project; ask if unsure.
- Don't mark the user's issues Done unless they ask, and don't delete files under `Sublinear/`.
- Everything you change is shown to the user as agent work to review. Say what you did in a comment or summary
  so the review is quick.
- Prefer the CLI/MCP over editing the markdown by hand. If you do edit by hand,
  keep the YAML frontmatter valid.
- Add `--json` to any command for structured output.
