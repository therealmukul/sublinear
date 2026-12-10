import { MarkdownRenderChild, setIcon } from "obsidian";
import type { IssueFilter, StatusType } from "../../core/types";
import type SublinearPlugin from "../main";
import { avatar, labelChip, starIcon, statusIcon } from "./icons";

/**
 * ```sublinear
 * project: platform            (includes sub-projects)
 * week: this                   (this, next, 2026-W50)  or  backlog: true
 * due: +7d                     (due on/before: today, fri, +7d, 2026-12-31)
 * status: todo, in progress    (or type: doing, review)
 * label: bug
 * agent: claude
 * important: true
 * limit: 10
 * ```
 * Live issue lists inside any note: daily notes, weekly reviews, project briefs.
 */
export function parseEmbedQuery(src: string): { filter: IssueFilter; limit: number; title?: string } {
  const filter: IssueFilter = {};
  let limit = 25;
  let title: string | undefined;
  const list = (v: string) => v.split(",").map((s) => s.trim()).filter(Boolean);
  const yes = (v: string) => /^(true|yes|1|)$/i.test(v.trim());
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
      case "label":
      case "labels":
        filter.label = list(v);
        break;
      case "project":
      case "workstream":
        filter.project = v.trim().replace(/^\+/, "");
        break;
      case "cycle":
      case "week":
        filter.week = v.trim();
        break;
      case "backlog":
        filter.backlog = yes(v);
        break;
      case "due":
        filter.dueBefore = v.trim();
        break;
      case "agent":
        filter.agent = v.trim().replace(/^@/, "");
        break;
      case "important":
        filter.important = yes(v);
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
  if (!filter.status && !filter.statusType) filter.statusType = ["todo", "doing", "review"];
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
    if (!this.plugin.ready) return void el.createDiv({ cls: "tl-muted", text: "Sublinear workspace not set up yet." });
    const ws = this.plugin.ws;
    try {
      const q = parseEmbedQuery(this.src);
      const issues = ws.query(q.filter);
      const head = el.createDiv({ cls: "tl-embed-head" });
      setIcon(head.createSpan(), "list-todo");
      head.createSpan({ text: q.title ?? "Sublinear" });
      head.createSpan({ cls: "tl-group-count", text: String(issues.length) });
      if (!issues.length) el.createDiv({ cls: "tl-muted tl-pad", text: "No matching issues." });
      for (const i of issues.slice(0, q.limit)) {
        const live = ws.isLeaseActive(i);
        const r = el.createDiv({ cls: "tl-row tl-embed-row" + (live ? " is-live" : "") });
        statusIcon(r.createSpan({ cls: "tl-row-status" }), ws.status(i.status));
        starIcon(r, i.important);
        r.createSpan({ cls: "tl-row-id tl-mono", text: i.id });
        r.createSpan({ cls: "tl-row-title", text: i.title });
        const meta = r.createSpan({ cls: "tl-row-meta" });
        for (const l of i.labels.slice(0, 2)) labelChip(meta, l, ws.config.labels.find((x) => x.name === l)?.color);
        if (i.agent) avatar(meta, `agent:${i.agent}`, { live, size: 16 });
        r.onclick = () => this.plugin.revealIssue(i.id);
      }
      if (issues.length > q.limit) el.createDiv({ cls: "tl-muted tl-pad", text: `… ${issues.length - q.limit} more` });
    } catch (e) {
      el.createDiv({ cls: "tl-muted", text: `Sublinear query error: ${(e as Error).message}` });
    }
  }
}
