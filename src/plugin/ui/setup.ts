import * as fs from "fs";
import { Modal, Notice, Setting } from "obsidian";
import SKILL from "../../../skills/sublinear/SKILL.md";
import { CLAUDE_SKILL_PATH, cliInstalled, CLI_PATH, CODEX_AGENTS_PATH, installCli, installGlobalAgentFiles } from "../../agent/integrate";
import type SublinearPlugin from "../main";
import { CLI_SOURCE } from "../cliSource";

/**
 * "Connect AI agents" — make the tracker usable by Claude Code / Codex from
 * anywhere on this machine: install the CLI, teach the agents about it, and
 * register the MCP server. (`npm run setup` does all of this in one go.)
 */
export class AgentSetupModal extends Modal {
  constructor(private plugin: SublinearPlugin) {
    super(plugin.app);
  }

  onOpen() {
    this.modalEl.addClass("tl-setup-modal");
    this.render();
  }

  private render() {
    const { contentEl } = this;
    contentEl.empty();
    this.titleEl.setText("Connect AI agents");
    const wsDir = this.plugin.workspaceAbsPath();

    contentEl.createEl("p", {
      cls: "tl-muted",
      text: "Claude Code and Codex can plan your week, capture tasks, write standups and do tasks for you. They work on the markdown files directly, so Obsidian doesn't need to be open.",
    });

    contentEl.createEl("h4", { text: "1 · Install the sublinear command" });
    const installed = cliInstalled();
    new Setting(contentEl)
      .setName(installed ? "Installed ✓" : "Not installed")
      .setDesc(`Writes ${CLI_PATH}, a shim at ~/.local/bin/sublinear, and makes this vault the default workspace.`)
      .addButton((b) =>
        b
          .setButtonText(installed ? "Reinstall / update" : "Install")
          .setCta()
          .onClick(() => {
            try {
              const r = installCli(CLI_SOURCE, wsDir);
              new Notice(r.onPath ? "sublinear installed" : `sublinear installed at ${r.shim} — add ~/.local/bin to your PATH`, 8000);
              this.render();
            } catch (e) {
              new Notice(`Install failed: ${(e as Error).message}`);
            }
          }),
      );

    contentEl.createEl("h4", { text: "2 · Teach your agents about Sublinear" });
    const taught = fs.existsSync(CLAUDE_SKILL_PATH);
    new Setting(contentEl)
      .setName(taught ? "Installed ✓" : "Not installed")
      .setDesc(`Claude Code skill at ${CLAUDE_SKILL_PATH} and a section in ${CODEX_AGENTS_PATH}, so every session knows where your work lives.`)
      .addButton((b) =>
        b.setButtonText(taught ? "Update" : "Install").onClick(() => {
          try {
            new Notice(installGlobalAgentFiles(SKILL).join("\n"), 8000);
            this.render();
          } catch (e) {
            new Notice(`Failed: ${(e as Error).message}`);
          }
        }),
      );

    contentEl.createEl("h4", { text: "3 · Register the MCP server" });
    contentEl.createEl("p", { cls: "tl-muted", text: "Run once in a terminal. The Claude and Codex desktop apps share this config." });
    const mcp = `node ${CLI_PATH} mcp`;
    this.codeRow(contentEl, "Claude Code", `claude mcp add sublinear -s user -- ${mcp}`);
    this.codeRow(contentEl, "Codex", `codex mcp add sublinear -- ${mcp}`);
    this.codeRow(
      contentEl,
      "JSON (Cursor, others)",
      JSON.stringify({ mcpServers: { sublinear: { command: "node", args: [CLI_PATH, "mcp"] } } }, null, 2),
    );

    contentEl.createEl("h4", { text: "Try asking your agent" });
    this.codeRow(contentEl, "Plan", "What's on my plate this week? Plan the rest of it — anything overdue first.");
    this.codeRow(contentEl, "Capture", "Add a task to review Priya's design doc by Thursday under the Payments workstream.");
    this.codeRow(contentEl, "Report", "Write my standup from Sublinear.");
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
