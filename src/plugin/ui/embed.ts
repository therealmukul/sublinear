import { MarkdownRenderChild, setIcon } from "obsidian";
import type { IssueFilter, Priority, StatusType } from "../../core/types";
import type SublinearPlugin from "../main";
import { avatar, labelChip, priorityIcon, statusIcon } from "./icons";

/**
 * ```sublinear
 * status: todo, in progress
 * assignee: me
 * label: bug
 * workstream: platform        (or project: stripe-v3)
 * cycle: this                  (this, next, 2026-W50)
 * due: +7d                     (due on/before: today, fri, +7d, 2026-12-31)
 * limit: 10
 * ```
 * Live issue lists inside any note — daily notes, weekly reviews, project briefs.
 */
export function parseEmbedQuery(src: string, me: string): { filter: IssueFilter; limit: number; title?: string } {
  const filter: IssueFilter = {};
  let limit = 25;
  let title: string | undefined;
  const list = (v: string) => v.split(",").map((s) => s.trim()).filter(Boolean);
  for (const line of src.split("\n")) {
    const m = line.match(/^\s*([\w-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const [, k, v] = m;
    switch (k.toLowerCase()) {
      case "status":
        filter.status = list(v);
        break;
      case "type":
        filter.statusType = list(v) as StatusType[];
        break;
      case "assignee":
        filter.assignee = list(v).map((a) => (a === "me" ? me : a));
        break;
      case "label":
      case "labels":
        filter.label = list(v);
        break;
      case "project":
        filter.project = v.trim();
        break;
      case "workstream":
      case "ws":
        filter.workstream = v.trim();
        break;
      case "cycle":
      case "week":
        filter.cycle = v.trim();
        break;
      case "due":
        filter.dueBefore = v.trim();
        break;
      case "parent":
        filter.parent = v.trim();
        break;
      case "priority":
        filter.priority = list(v).map(Number) as Priority[];
        break;
      case "text":
        filter.text = v.trim();
        break;
      case "limit":
        limit = Number(v) || limit;
        break;
      case "title":
        title = v.trim();
        break;
    }
  }
  if (!filter.status && !filter.statusType) filter.statusType = ["backlog", "unstarted", "started", "review"];
  return { filter, limit, title };
}

export class SublinearEmbed extends MarkdownRenderChild {
  constructor(el: HTMLElement, private plugin: SublinearPlugin, private src: string) {
    super(el);
  }

  onload() {
    this.render();
    this.plugin.embeds.add(this);
  }

  onunload() {
    this.plugin.embeds.delete(this);
  }

  render() {
    const el = this.containerEl;
    el.empty();
    el.addClass("tl-embed");
    if (!this.plugin.ready) {
      el.createDiv({ cls: "tl-muted", text: "Sublinear workspace not initialised." });
      return;
    }
    const ws = this.plugin.ws;
    let q;
    try {
      q = parseEmbedQuery(this.src, this.plugin.me);
      const issues = ws.query(q.filter);
      const head = el.createDiv({ cls: "tl-embed-head" });
      setIcon(head.createSpan(), "list-todo");
      head.createSpan({ text: q.title ?? "Sublinear" });
      head.createSpan({ cls: "tl-group-count", text: String(issues.length) });
      if (!issues.length) el.createDiv({ cls: "tl-muted tl-pad", text: "No matching issues." });
      for (const i of issues.slice(0, q.limit)) {
        const r = el.createDiv({ cls: "tl-row tl-embed-row" + (ws.isLeaseActive(i) ? " is-live" : "") });
        priorityIcon(r.createSpan({ cls: "tl-row-pri" }), i.priority);
        r.createSpan({ cls: "tl-row-id tl-mono", text: i.id });
        statusIcon(r.createSpan({ cls: "tl-row-status" }), ws.status(i.status));
        r.createSpan({ cls: "tl-row-title", text: i.title });
        const meta = r.createSpan({ cls: "tl-row-meta" });
        for (const l of i.labels.slice(0, 2)) labelChip(meta, l, ws.config.labels.find((x) => x.name === l)?.color);
        avatar(r.createSpan({ cls: "tl-row-avatar" }), i.assignee, { live: ws.isLeaseActive(i) });
        r.onclick = () => this.plugin.revealIssue(i.id);
      }
      if (issues.length > q.limit) el.createDiv({ cls: "tl-muted tl-pad", text: `… ${issues.length - q.limit} more` });
    } catch (e) {
      el.createDiv({ cls: "tl-muted", text: `Sublinear query error: ${(e as Error).message}` });
    }
  }
}
