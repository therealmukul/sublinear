import { Modal, Notice, setIcon } from "obsidian";
import { dueLabel, parseDue, resolveWeek, weekLabel } from "../../core/dates";
import { parseQuickAdd, QUICK_ADD_TOKEN } from "../../core/quickadd";
import type { CreateIssueInput } from "../../core/store";
import type SublinearPlugin from "../main";
import { labelChip, starIcon } from "./icons";
import { agentMenu, dueMenu, labelMenu, projectMenu, weekMenu } from "./pickers";

/**
 * The "C" modal: a title (with quick-add tokens), notes, and a few optional
 * chips. Nothing else is required: an issue with no week lands in the backlog.
 */
export class CreateIssueModal extends Modal {
  private props: CreateIssueInput;
  private createMore = false;

  constructor(private plugin: SublinearPlugin, defaults: Partial<CreateIssueInput> = {}) {
    super(plugin.app);
    this.props = { title: "", labels: [], ...defaults };
  }

  onOpen() {
    this.modalEl.addClass("tl-create-modal");
    this.render();
  }

  private render() {
    const ws = this.plugin.ws;
    const { contentEl } = this;
    contentEl.empty();

    const title = contentEl.createEl("input", {
      cls: "tl-create-title",
      type: "text",
      attr: { placeholder: "What needs doing?   (try: Review Q1 roadmap +platform due:fri week:this !)" },
    });
    title.value = this.props.title;
    const preview = contentEl.createDiv({ cls: "tl-create-preview" });
    const desc = contentEl.createEl("textarea", {
      cls: "tl-create-desc",
      attr: { placeholder: "Notes… Markdown, [[links]], and - [ ] checklist items", rows: "6" },
    });
    desc.value = this.props.description ?? "";
    const chips = contentEl.createDiv({ cls: "tl-create-props" });
    const footer = contentEl.createDiv({ cls: "tl-create-footer" });

    const parsed = (): CreateIssueInput => {
      const q = parseQuickAdd(title.value);
      return {
        ...this.props,
        ...Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length))),
        title: q.title,
        labels: [...new Set([...(this.props.labels ?? []), ...(q.labels ?? [])])],
      };
    };

    const renderPreview = () => {
      preview.empty();
      const tokens = title.value.split(/\s+/).filter((t) => QUICK_ADD_TOKEN.test(t));
      if (tokens.length) preview.createSpan({ cls: "tl-muted", text: "Parsed: " + tokens.join("  ") });
    };

    const renderChips = () => {
      chips.empty();
      const p = parsed();
      const btn = (icon: string | null, text: string, onClick: (e: MouseEvent) => void, on = false) => {
        const b = chips.createEl("button", { cls: "tl-chip-btn" + (on ? " is-set" : "") });
        if (icon) setIcon(b.createSpan(), icon);
        b.createSpan({ text });
        b.addEventListener("click", onClick);
        return b;
      };
      let projectName: string | undefined;
      if (p.project) {
        try {
          projectName = ws.project(ws.resolveProject(p.project))?.name;
        } catch {
          projectName = `${p.project}?`;
        }
      }
      btn("folder", projectName ?? "Project", (e) => projectMenu(ws, e, p.project, (s) => ((this.props.project = s), renderChips())), !!p.project);
      let week: string | undefined;
      try {
        week = p.week ? resolveWeek(p.week, ws.now()) : undefined;
      } catch {
        week = undefined;
      }
      btn("calendar-range", week ? (week === ws.currentWeek() ? "This week" : weekLabel(week)) : "Backlog", (e) => weekMenu(ws, e, week, (w) => ((this.props.week = w), renderChips())), !!week);
      let due: string | undefined;
      try {
        due = p.due ? parseDue(p.due, ws.now()) : undefined;
      } catch {
        due = undefined;
      }
      btn("calendar", due ? `Due ${dueLabel(due, ws.now())}` : "Due date", (e) => dueMenu(this.app, ws, e, due, (d) => ((this.props.due = d), renderChips())), !!due);
      const imp = chips.createEl("button", { cls: "tl-chip-btn" + (p.important ? " is-set" : "") });
      starIcon(imp, !!p.important);
      imp.createSpan({ text: "Important" });
      imp.onclick = () => ((this.props.important = !p.important), renderChips());
      const lb = chips.createEl("button", { cls: "tl-chip-btn" + (p.labels?.length ? " is-set" : "") });
      if (p.labels?.length) for (const l of p.labels) labelChip(lb, l, ws.config.labels.find((x) => x.name === l)?.color);
      else {
        setIcon(lb.createSpan(), "tag");
        lb.createSpan({ text: "Labels" });
      }
      lb.onclick = (e) => labelMenu(this.app, ws, e, p.labels ?? [], (ls) => ((this.props.labels = ls), renderChips()));
      btn("bot", p.agent ? `Delegate to ${p.agent}` : "Agent", (e) => agentMenu(ws, e, p.agent, (a) => ((this.props.agent = a), renderChips())), !!p.agent);
    };

    title.addEventListener("input", () => (renderPreview(), renderChips()));
    desc.addEventListener("input", () => (this.props.description = desc.value));

    const more = footer.createEl("label", { cls: "tl-create-more" });
    const cb = more.createEl("input", { type: "checkbox" });
    cb.checked = this.createMore;
    cb.addEventListener("change", () => (this.createMore = cb.checked));
    more.appendText(" Create more");
    const submit = footer.createEl("button", { cls: "mod-cta", text: "Create" });
    footer.createSpan({ cls: "tl-kbd-hint", text: "⌘↵" });

    const doCreate = async () => {
      const p = parsed();
      p.description = desc.value;
      if (!p.title.trim()) return title.focus();
      try {
        const issue = await ws.create(p, this.plugin.me);
        new Notice(`Created ${issue.id}: ${issue.title}`);
        this.plugin.onIssueCreated(issue);
        if (this.createMore) {
          this.props = { title: "", labels: p.labels, project: issue.project, week: issue.week, important: false };
          this.render();
        } else this.close();
      } catch (e) {
        new Notice(`Sublinear: ${(e as Error).message}`);
      }
    };
    submit.addEventListener("click", doCreate);
    contentEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        doCreate();
      } else if (e.key === "Enter" && e.target === title) {
        e.preventDefault();
        desc.focus();
      }
    });

    renderPreview();
    renderChips();
    setTimeout(() => title.focus(), 0);
  }

  onClose() {
    this.contentEl.empty();
  }
}
