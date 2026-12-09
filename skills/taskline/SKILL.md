---
name: taskline
description: Use the Taskline issue tracker (a Linear-style tracker stored as markdown in the user's Obsidian vault) to find, claim, work on, and report back on issues. Use whenever the user mentions a Taskline issue id (like TL-12), says "pick up the next issue", "what should I work on", "file a ticket/issue", "update the issue", or asks you to work through the backlog.
---

# Taskline

Taskline is the issue tracker this team shares between humans and coding agents.
Issues are markdown files in an Obsidian vault; you interact through the
`taskline` CLI (or the `taskline_*` MCP tools if they are connected — same
behaviour, same names).

Your identity in activity logs is detected automatically (`agent:claude`).
Humans watch the board live in Obsidian, so keep the issue state truthful.

## The loop

```bash
taskline status                 # orient: counts, live claims, what's assigned to you
taskline inbox                  # unanswered comments/review feedback for you — handle these first
taskline next --claim           # take the top unblocked Todo issue (or: taskline claim TL-12)
taskline context TL-12          # FULL brief: description, acceptance criteria, linked notes, comments
# ...do the work on the branch it gives you...
taskline note TL-12 "migrations done, starting API"   # short progress notes
taskline check TL-12 2          # tick acceptance criterion #2
taskline heartbeat TL-12        # renew your claim on long tasks (lease ≈ 30 min)
taskline done TL-12 --summary "what changed, how verified" --pr <url>
```

`done` posts your summary, records the PR, releases the claim and moves the
issue to **In Review**. A human moves it to Done. Only pass `--complete` if
the human said to close it directly.

## Rules

- **Always `claim` before working.** It prevents two agents doing the same issue.
  If claim fails because another agent holds it, pick something else.
- **Read `context` before coding.** Linked `[[notes]]` in the vault are inlined
  there — specs, designs and decisions live in them.
- **Questions → comment, then stop.** `taskline comment TL-12 "Should X or Y?"`
  The human answers on the issue; you'll see it in `taskline inbox`.
- **Don't scope-creep.** Found a bug or follow-up? File it:
  `taskline create "Handle expired tokens p2 #bug" --parent TL-12`
- **Blocked?** `taskline release TL-12 --status todo` and comment why.
- Use `--json` on any command when you need structured output.

## Creating good issues

```bash
taskline create "Add rate limiting to /api/login p1 #security +web-app" \
  -d "Why: brute force risk.

- [ ] 5 attempts / minute / IP
- [ ] 429 with Retry-After
- [ ] tests"
```

Quick-add tokens in titles: `p0-p4` priority (1 = urgent), `#label`,
`@assignee` (`@claude` → `agent:claude`), `+project`, `^TL-3` parent,
`!TL-9` blocked by, `~3` estimate, `>status`.

## Reference

| Command | Purpose |
| --- | --- |
| `taskline ls [--mine] [--status todo] [--label bug] [text]` | list open issues |
| `taskline show TL-12` | fields + description + comments |
| `taskline update TL-12 --status review --priority 2 --add-label x --pr url` | edit fields |
| `taskline release TL-12 [--status todo]` | give up a claim |
| `taskline projects` | projects and their repo paths |
