import { FuzzySuggestModal, Menu, Modal, Notice, Setting, type App } from "obsidian";
import { dueLabel, parseDue, shiftWeek, weekLabel } from "../../core/dates";
import type { Workspace } from "../../core/store";
import { STATUSES, type Issue, type Project } from "../../core/types";

type Pos = MouseEvent | KeyboardEvent | HTMLElement;

function show(menu: Menu, at: Pos) {
  if (at instanceof MouseEvent) menu.showAtMouseEvent(at);
  else {
    const el = at instanceof HTMLElement ? at : (document.activeElement as HTMLElement | null);
    const r = el?.getBoundingClientRect();
    menu.showAtPosition(r ? { x: r.left, y: r.bottom + 4 } : { x: innerWidth / 2, y: innerHeight / 3 });
  }
}

export function statusMenu(at: Pos, current: string | undefined, pick: (s: string) => void) {
  const m = new Menu();
  STATUSES.forEach((s, i) =>
    m.addItem((it) => it.setTitle(s.name).setChecked(s.name === current).setSection(i < 3 ? "open" : "closed").onClick(() => pick(s.name))),
  );
  show(m, at);
}

/** Plan into a week, or back to the backlog. */
export function weekMenu(ws: Workspace, at: Pos, current: string | undefined, pick: (w: string | undefined) => void) {
  const m = new Menu();
  const cur = ws.currentWeek();
  const opts: [string, string][] = [
    ["This week", cur],
    ["Next week", shiftWeek(cur, 1)],
    ["In two weeks", shiftWeek(cur, 2)],
  ];
  for (const [label, w] of opts)
    m.addItem((it) => it.setTitle(`${label}  ·  ${weekLabel(w)}`).setIcon("calendar-range").setChecked(current === w).onClick(() => pick(w)));
  if (current && !opts.some(([, w]) => w === current)) m.addItem((it) => it.setTitle(`${weekLabel(current)} (${current})`).setChecked(true));
  m.addItem((it) => it.setTitle("Backlog (no week)").setIcon("inbox").setSection("none").setChecked(!current).onClick(() => pick(undefined)));
  show(m, at);
}

export function dueMenu(app: App, ws: Workspace, at: Pos, current: string | undefined, pick: (d: string | undefined) => void) {
  const m = new Menu();
  const now = ws.now();
  for (const q of ["today", "tomorrow", "fri", "next mon", "+1w"]) {
    const d = parseDue(q, now);
    m.addItem((it) => it.setTitle(`${dueLabel(d, now)}  ·  ${d}`).setIcon("calendar").setChecked(current === d).onClick(() => pick(d)));
  }
  m.addItem((it) =>
    it.setTitle("Pick a date…").setIcon("calendar-search").setSection("custom").onClick(() =>
      new PromptModal(app, "Due date", current ?? "", (v) => {
        if (!v.trim()) return pick(undefined);
        try {
          pick(parseDue(v, ws.now()));
        } catch (e) {
          new Notice((e as Error).message);
        }
      }, { placeholder: "fri, +3d, 12/15, 2026-12-15", cta: "Set due date" }).open(),
    ),
  );
  if (current) m.addItem((it) => it.setTitle("No due date").setIcon("x").setSection("custom").onClick(() => pick(undefined)));
  show(m, at);
}

export function labelMenu(app: App, ws: Workspace, at: Pos, current: string[], pick: (labels: string[]) => void) {
  const m = new Menu();
  const all = [...new Set([...ws.config.labels.map((l) => l.name), ...current])];
  for (const l of all)
    m.addItem((it) => it.setTitle(l).setChecked(current.includes(l)).onClick(() => pick(current.includes(l) ? current.filter((x) => x !== l) : [...current, l])));
  m.addItem((it) =>
    it.setTitle("New label…").setIcon("plus").setSection("new").onClick(() => {
      new PromptModal(app, "New label", "", async (name) => {
        const n = name.trim().replace(/^#/, "");
        if (!n) return;
        if (!ws.config.labels.some((l) => l.name === n)) {
          ws.config.labels.push({ name: n, color: "#95a2b3" });
          await ws.saveConfig();
        }
        pick([...current, n]);
      }).open();
    }),
  );
  show(m, at);
}

/** Projects as an indented menu (done projects left out). */
export function projectMenu(ws: Workspace, at: Pos, current: string | undefined, pick: (slug: string | undefined) => void) {
  const m = new Menu();
  m.addItem((it) => it.setTitle("No project").setIcon("circle-dashed").setChecked(!current).onClick(() => pick(undefined)));
  for (const { project: p, depth } of projectList(ws))
    m.addItem((it) =>
      it.setTitle(`${"   ".repeat(depth)}${p.name}`).setIcon(depth ? "corner-down-right" : "folder").setSection("projects").setChecked(current === p.slug).onClick(() => pick(p.slug)),
    );
  show(m, at);
}

/** Who does it: you, or an agent. */
export function agentMenu(ws: Workspace, at: Pos, current: string | undefined, pick: (agent: string | undefined) => void) {
  const m = new Menu();
  m.addItem((it) => it.setTitle("Me").setIcon("user").setChecked(!current).onClick(() => pick(undefined)));
  for (const a of ws.config.agents)
    m.addItem((it) => it.setTitle(`Delegate to ${a.name}`).setIcon("bot").setSection("agents").setChecked(current === a.id).onClick(() => pick(a.id)));
  show(m, at);
}

/** Projects in tree order with their depth. */
export function projectList(ws: Workspace, opts: { includeDone?: boolean } = {}): { project: Project; depth: number }[] {
  const out: { project: Project; depth: number }[] = [];
  const walk = (parent: string | undefined, depth: number) => {
    for (const p of ws.children(parent)) {
      if (p.status === "done" && !opts.includeDone) continue;
      out.push({ project: p, depth });
      walk(p.slug, depth + 1);
    }
  };
  walk(undefined, 0);
  return out;
}

interface ProjectItem {
  label: string;
  slug?: string;
}

export class ProjectSuggestModal extends FuzzySuggestModal<ProjectItem> {
  private items: ProjectItem[];
  constructor(
    app: App,
    ws: Workspace,
    placeholder: string,
    private onPick: (slug: string | undefined) => void,
    opts: { allowNone?: boolean; includeDone?: boolean; exclude?: Set<string> } = {},
  ) {
    super(app);
    this.setPlaceholder(placeholder);
    this.items = opts.allowNone ? [{ label: "No project" }] : [];
    for (const { project: p } of projectList(ws, { includeDone: opts.includeDone })) {
      if (opts.exclude?.has(p.slug)) continue;
      const path = [...ws.ancestors(p.slug)].reverse().map((a) => a.name);
      this.items.push({ label: [...path, p.name].join(" › ") + (p.status === "done" ? " (done)" : ""), slug: p.slug });
    }
  }
  getItems() {
    return this.items;
  }
  getItemText(i: ProjectItem) {
    return i.label;
  }
  onChooseItem(i: ProjectItem) {
    this.onPick(i.slug);
  }
}

export class IssueSuggestModal extends FuzzySuggestModal<Issue> {
  constructor(app: App, private issues: Issue[], private onPick: (i: Issue) => void, placeholder = "Search issues…") {
    super(app);
    this.setPlaceholder(placeholder);
  }
  getItems() {
    return this.issues;
  }
  getItemText(i: Issue) {
    return `${i.id} ${i.title}`;
  }
  onChooseItem(i: Issue) {
    this.onPick(i);
  }
}

export class PromptModal extends Modal {
  constructor(
    app: App,
    private heading: string,
    private initial: string,
    private onSubmit: (v: string) => void,
    private opts: { multiline?: boolean; placeholder?: string; cta?: string } = {},
  ) {
    super(app);
  }
  onOpen() {
    this.titleEl.setText(this.heading);
    let value = this.initial;
    const submit = () => {
      this.close();
      this.onSubmit(value);
    };
    const input = this.opts.multiline
      ? this.contentEl.createEl("textarea", { cls: "tl-prompt-input", attr: { rows: "6", placeholder: this.opts.placeholder ?? "" } })
      : this.contentEl.createEl("input", { cls: "tl-prompt-input", type: "text", attr: { placeholder: this.opts.placeholder ?? "" } });
    input.value = value;
    input.addEventListener("input", () => (value = input.value));
    (input as HTMLElement).addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key === "Enter" && (!this.opts.multiline || e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        submit();
      }
    });
    new Setting(this.contentEl).addButton((b) => b.setButtonText(this.opts.cta ?? "Save").setCta().onClick(submit));
    setTimeout(() => input.focus(), 0);
  }
  onClose() {
    this.contentEl.empty();
  }
}
