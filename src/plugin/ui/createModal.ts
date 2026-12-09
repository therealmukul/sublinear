import { Modal, Notice, setIcon } from "obsidian";
import { parseQuickAdd } from "../../core/quickadd";
import type { CreateIssueInput } from "../../core/store";
import { PRIORITY_LABELS, type Priority } from "../../core/types";
import type TasklinePlugin from "../main";
import { avatar, displayName, labelChip, priorityIcon, statusIcon } from "./icons";
import { assigneeMenu, IssueSuggestModal, labelMenu, priorityMenu, projectMenu, statusMenu } from "./pickers";

/**
 * Linear's "C" modal: title with quick-add tokens, markdown description, a
 * row of property buttons, ⌘↵ to create, "create more" to keep going.
 */
export class CreateIssueModal extends Modal {
  private props: CreateIssueInput;
  private createMore = false;

  constructor(private plugin: TasklinePlugin, defaults: Partial<CreateIssueInput> = {}) {
    super(plugin.app);
    this.props = { title: "", labels: [], blockedBy: [], ...defaults };
  }

  onOpen() {
    this.modalEl.addClass("tl-create-modal");
    this.render();
  }

  private render() {
    const ws = this.plugin.ws;
    const { contentEl } = this;
    contentEl.empty();

    const crumb = contentEl.createDiv({ cls: "tl-create-crumb" });
    crumb.createSpan({ cls: "tl-key-badge", text: ws.config.key });
    crumb.createSpan({ text: "› New issue" + (this.props.parent ? ` (sub-issue of ${this.props.parent})` : "") });

    const title = contentEl.createEl("input", {
      cls: "tl-create-title",
      type: "text",
      attr: { placeholder: "Issue title   (try: Fix login p1 #bug @claude)" },
    });
    title.value = this.props.title;
    const preview = contentEl.createDiv({ cls: "tl-create-preview" });

    const desc = contentEl.createEl("textarea", {
      cls: "tl-create-desc",
      attr: { placeholder: "Add description… Markdown, [[links]] to notes, and - [ ] acceptance criteria", rows: "7" },
    });
    desc.value = this.props.description ?? "";

    const chips = contentEl.createDiv({ cls: "tl-create-props" });
    const footer = contentEl.createDiv({ cls: "tl-create-footer" });

    const parsed = () => {
      const q = parseQuickAdd(title.value, ws.config);
      return {
        ...this.props,
        ...Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length))),
        title: q.title,
        labels: [...new Set([...(this.props.labels ?? []), ...(q.labels ?? [])])],
        blockedBy: [...new Set([...(this.props.blockedBy ?? []), ...(q.blockedBy ?? [])])],
      } as CreateIssueInput;
    };

    const renderPreview = () => {
      preview.empty();
      const tokens = title.value.split(/\s+/).filter((t) => /^(p[0-4]|#[\w/-]+|@[\w:.-]+|\+[\w-]+|\^\w+-\d+|![A-Za-z]+-\d+|~\d+|>[\w-]+)$/.test(t));
      if (tokens.length) preview.createSpan({ cls: "tl-muted", text: "Parsed: " + tokens.join("  ") });
    };

    const renderChips = () => {
      chips.empty();
      const p = parsed();
      const btn = (render: (el: HTMLElement) => void, onClick: (e: MouseEvent) => void) => {
        const b = chips.createEl("button", { cls: "tl-chip-btn" });
        render(b);
        b.addEventListener("click", onClick);
      };
      const status = p.status ? ws.resolveStatusSafe(p.status) : ws.firstStatusOfType("unstarted");
      btn(
        (b) => {
          statusIcon(b, ws.status(status));
          b.createSpan({ text: status });
        },
        (e) => statusMenu(ws, e, status, (s) => ((this.props.status = s), renderChips())),
      );
      btn(
        (b) => {
          priorityIcon(b, (p.priority ?? 0) as Priority);
          b.createSpan({ text: p.priority ? PRIORITY_LABELS[p.priority] : "Priority" });
        },
        (e) => priorityMenu(e, p.priority, (v) => ((this.props.priority = v), renderChips())),
      );
      btn(
        (b) => {
          avatar(b, p.assignee, { size: 16 });
          b.createSpan({ text: p.assignee ? displayName(p.assignee) : "Assignee" });
        },
        (e) => assigneeMenu(ws, this.plugin.me, e, p.assignee, (a) => ((this.props.assignee = a || undefined), renderChips())),
      );
      btn(
        (b) => {
          if (p.labels?.length) for (const l of p.labels) labelChip(b, l, ws.config.labels.find((x) => x.name === l)?.color);
          else {
            setIcon(b.createSpan(), "tag");
            b.createSpan({ text: "Labels" });
          }
        },
        (e) => labelMenu(this.app, ws, e, p.labels ?? [], (ls) => ((this.props.labels = ls), renderChips())),
      );
      btn(
        (b) => {
          setIcon(b.createSpan(), "folder-kanban");
          b.createSpan({ text: p.project ? ws.project(p.project)?.name ?? p.project : "Project" });
        },
        (e) => projectMenu(ws, e, p.project, (v) => ((this.props.project = v || undefined), renderChips())),
      );
      btn(
        (b) => {
          setIcon(b.createSpan(), "git-fork");
          b.createSpan({ text: p.parent ? `Parent ${p.parent}` : "Parent" });
        },
        () =>
          new IssueSuggestModal(this.app, ws.query({ statusType: ["backlog", "unstarted", "started", "review"] }), (i) => {
            this.props.parent = i.id;
            renderChips();
          }).open(),
      );
      if (p.blockedBy?.length) btn((b) => b.createSpan({ text: `Blocked by ${p.blockedBy!.join(", ")}` }), () => ((this.props.blockedBy = []), renderChips()));
    };

    title.addEventListener("input", () => {
      renderPreview();
      renderChips();
    });
    desc.addEventListener("input", () => (this.props.description = desc.value));

    const more = footer.createEl("label", { cls: "tl-create-more" });
    const cb = more.createEl("input", { type: "checkbox" });
    cb.checked = this.createMore;
    cb.addEventListener("change", () => (this.createMore = cb.checked));
    more.appendText(" Create more");
    const submit = footer.createEl("button", { cls: "mod-cta", text: "Create issue" });
    footer.createSpan({ cls: "tl-kbd-hint", text: "⌘↵" });

    const doCreate = async () => {
      const p = parsed();
      p.description = desc.value;
      if (!p.title.trim()) {
        title.focus();
        return;
      }
      try {
        const issue = await ws.create(p, this.plugin.me);
        new Notice(`Created ${issue.id} — ${issue.title}`);
        this.plugin.onIssueCreated(issue);
        if (this.createMore) {
          this.props = { title: "", labels: p.labels, blockedBy: [], project: p.project, parent: p.parent, status: p.status };
          this.render();
        } else this.close();
      } catch (e) {
        new Notice(`Taskline: ${(e as Error).message}`);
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
