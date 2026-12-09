import { Modal, Notice, Setting } from "obsidian";
import SKILL from "../../../skills/taskline/SKILL.md";
import { cliInstalled, CLI_PATH, installCli, linkRepo } from "../../agent/integrate";
import type TasklinePlugin from "../main";
import { CLI_SOURCE } from "../cliSource";

/**
 * "Connect agents" — the one-stop setup for making a vault's tracker usable
 * by Claude Code, Codex, Cursor & co: install the CLI, register the MCP
 * server, and link code repos (link file + skill + AGENTS.md section).
 */
export class AgentSetupModal extends Modal {
  constructor(private plugin: TasklinePlugin) {
    super(plugin.app);
  }

  onOpen() {
    this.modalEl.addClass("tl-setup-modal");
    this.render();
  }

  private render() {
    const { contentEl } = this;
    contentEl.empty();
    this.titleEl.setText("Connect coding agents");
    const wsDir = this.plugin.workspaceAbsPath();

    contentEl.createEl("p", {
      cls: "tl-muted",
      text: "Agents read and update issues through the taskline CLI or its MCP server. Both work directly on the markdown files in your vault, so Obsidian doesn't even need to be open.",
    });

    // 1 — CLI
    contentEl.createEl("h4", { text: "1 · Install the taskline command" });
    const installed = cliInstalled();
    new Setting(contentEl)
      .setName(installed ? "Installed ✓" : "Not installed")
      .setDesc(`Writes ${CLI_PATH}, a shim at ~/.local/bin/taskline, and sets this vault as the default workspace.`)
      .addButton((b) =>
        b
          .setButtonText(installed ? "Reinstall / update" : "Install")
          .setCta()
          .onClick(() => {
            try {
              const r = installCli(CLI_SOURCE, wsDir);
              new Notice(r.onPath ? "taskline installed" : `taskline installed at ${r.shim} — add ~/.local/bin to your PATH`, 8000);
              this.render();
            } catch (e) {
              new Notice(`Install failed: ${(e as Error).message}`);
            }
          }),
      );

    // 2 — MCP
    contentEl.createEl("h4", { text: "2 · Register the MCP server (optional)" });
    const mcp = `node ${CLI_PATH} mcp`;
    this.codeRow(contentEl, "Claude Code", `claude mcp add taskline -s user -- ${mcp}`);
    this.codeRow(contentEl, "Codex", `codex mcp add taskline -- ${mcp}`);
    this.codeRow(
      contentEl,
      "JSON (Cursor, others)",
      JSON.stringify({ mcpServers: { taskline: { command: "node", args: [CLI_PATH, "mcp"] } } }, null, 2),
    );

    // 3 — link a repo
    contentEl.createEl("h4", { text: "3 · Link a code repository" });
    contentEl.createEl("p", {
      cls: "tl-muted",
      text: "Agents started in the repo then find this workspace automatically and default to its project.",
    });
    let repo = "";
    let project = "";
    let skill = true;
    let agentsMd = true;
    new Setting(contentEl).setName("Repository path").addText((t) => t.setPlaceholder("~/projects/repos/my-app").onChange((v) => (repo = v.trim())));
    new Setting(contentEl).setName("Project").setDesc("Issues created from this repo land in this project.").addDropdown((d) => {
      d.addOption("", "— none / create from folder name —");
      for (const p of this.plugin.ws.allProjects()) d.addOption(p.slug, p.name);
      d.onChange((v) => (project = v));
    });
    new Setting(contentEl).setName("Install Claude Code skill").setDesc(".claude/skills/taskline/SKILL.md").addToggle((t) => t.setValue(true).onChange((v) => (skill = v)));
    new Setting(contentEl).setName("Add AGENTS.md section").setDesc("Read by Codex, Cursor, Amp, Claude (via @AGENTS.md) and others.").addToggle((t) => t.setValue(true).onChange((v) => (agentsMd = v)));
    new Setting(contentEl).addButton((b) =>
      b.setButtonText("Link repository").setCta().onClick(async () => {
        if (!repo) return new Notice("Enter a repository path");
        try {
          let slug = project;
          if (!slug) {
            const name = repo.replace(/\/+$/, "").split("/").pop()!;
            slug = name.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
            if (!this.plugin.ws.project(slug))
              await this.plugin.ws.saveProject({ slug, name, status: "active", repo: this.plugin.expandHome(repo), description: "" });
          } else {
            const p = this.plugin.ws.project(slug)!;
            if (!p.repo) await this.plugin.ws.saveProject({ ...p, repo: this.plugin.expandHome(repo) });
          }
          const done = linkRepo({ repo, workspaceDir: wsDir, project: slug, skill: skill ? SKILL : undefined, agentsMd });
          new Notice(`Linked ${repo}: ${done.join(", ")}`, 8000);
          this.plugin.changed();
          this.render();
        } catch (e) {
          new Notice(`Link failed: ${(e as Error).message}`);
        }
      }),
    );

    contentEl.createEl("h4", { text: "Try it" });
    this.codeRow(contentEl, "In a linked repo", `taskline status\ntaskline next --claim`);
    this.codeRow(contentEl, "Or just ask your agent", `Pick up the next Taskline issue and work on it.`);
  }

  private codeRow(parent: HTMLElement, label: string, code: string) {
    const wrap = parent.createDiv({ cls: "tl-code-row" });
    wrap.createDiv({ cls: "tl-muted", text: label });
    const box = wrap.createDiv({ cls: "tl-code" });
    box.createEl("pre", { text: code });
    const b = box.createEl("button", { text: "Copy" });
    b.onclick = () => {
      navigator.clipboard.writeText(code);
      new Notice("Copied");
    };
  }

  onClose() {
    this.contentEl.empty();
  }
}
