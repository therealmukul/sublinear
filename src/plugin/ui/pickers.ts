import { FuzzySuggestModal, Menu, Modal, Setting, type App } from "obsidian";
import type { Workspace } from "../../core/store";
import { PRIORITY_LABELS, type Issue, type Priority } from "../../core/types";
import { displayName } from "./icons";

type Pos = MouseEvent | KeyboardEvent | HTMLElement;

function show(menu: Menu, at: Pos) {
  if (at instanceof MouseEvent) menu.showAtMouseEvent(at);
  else {
    const el = at instanceof HTMLElement ? at : (document.activeElement as HTMLElement | null);
    const r = el?.getBoundingClientRect();
    menu.showAtPosition(r ? { x: r.left, y: r.bottom + 4 } : { x: innerWidth / 2, y: innerHeight / 3 });
  }
}

export function statusMenu(ws: Workspace, at: Pos, current: string | undefined, pick: (s: string) => void) {
  const m = new Menu();
  ws.config.statuses.forEach((s, i) =>
    m.addItem((it) =>
      it.setTitle(`${s.name}`).setChecked(s.name === current).setSection(String(i < 2 ? 0 : i < 4 ? 1 : 2)).onClick(() => pick(s.name)),
    ),
  );
  show(m, at);
}

export function priorityMenu(at: Pos, current: Priority | undefined, pick: (p: Priority) => void) {
  const m = new Menu();
  for (const p of [0, 1, 2, 3, 4] as Priority[])
    m.addItem((it) => it.setTitle(`${PRIORITY_LABELS[p]}  ·  ${p}`).setChecked(p === current).onClick(() => pick(p)));
  show(m, at);
}

export function assigneeMenu(ws: Workspace, me: string, at: Pos, current: string | undefined, pick: (a: string) => void) {
  const m = new Menu();
  m.addItem((it) => it.setTitle("Unassigned").setIcon("circle-dashed").setChecked(!current).onClick(() => pick("")));
  const humans = [...new Set([me, ...ws.config.members].filter(Boolean))];
  for (const h of humans)
    m.addItem((it) => it.setTitle(h === me ? `${h} (me)` : h).setIcon("user").setChecked(current === h).setSection("humans").onClick(() => pick(h)));
  for (const a of ws.config.agents)
    m.addItem((it) =>
      it.setTitle(a.name).setIcon("bot").setChecked(current === `agent:${a.id}`).setSection("agents").onClick(() => pick(`agent:${a.id}`)),
    );
  if (current && !humans.includes(current) && !ws.config.agents.some((a) => `agent:${a.id}` === current))
    m.addItem((it) => it.setTitle(displayName(current)).setChecked(true).setSection("other"));
  show(m, at);
}

export function labelMenu(app: App, ws: Workspace, at: Pos, current: string[], pick: (labels: string[]) => void) {
  const m = new Menu();
  const all = [...new Set([...ws.config.labels.map((l) => l.name), ...current])];
  for (const l of all)
    m.addItem((it) =>
      it.setTitle(l).setChecked(current.includes(l)).onClick(() => {
        pick(current.includes(l) ? current.filter((x) => x !== l) : [...current, l]);
      }),
    );
  m.addItem((it) =>
    it.setTitle("New label…").setIcon("plus").setSection("new").onClick(() => {
      new PromptModal(app, "New label", "", async (name) => {
        const n = name.trim();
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

export function projectMenu(ws: Workspace, at: Pos, current: string | undefined, pick: (p: string) => void) {
  const m = new Menu();
  m.addItem((it) => it.setTitle("No project").setChecked(!current).onClick(() => pick("")));
  for (const p of ws.allProjects())
    m.addItem((it) => it.setTitle(p.name).setIcon("folder-kanban").setChecked(current === p.slug).onClick(() => pick(p.slug)));
  show(m, at);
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
