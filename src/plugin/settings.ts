import { PluginSettingTab, Setting, type App } from "obsidian";
import type SublinearPlugin from "./main";

export interface SublinearSettings {
  folder: string;
  /** Your handle in activity logs and assignee fields. */
  me: string;
  showStatusBar: boolean;
}

export const DEFAULT_SETTINGS: SublinearSettings = {
  folder: "Sublinear",
  me: "",
  showStatusBar: true,
};

export class SublinearSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: SublinearPlugin) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    const p = this.plugin;
    containerEl.empty();

    new Setting(containerEl).setName("Workspace").setHeading();
    new Setting(containerEl)
      .setName("Folder")
      .setDesc("Vault folder that holds sublinear.json, issues/ and projects/.")
      .addText((t) =>
        t.setValue(p.settings.folder).onChange(async (v) => {
          p.settings.folder = v.trim().replace(/\/+$/, "") || "Sublinear";
          await p.saveSettings();
          await p.rebind();
        }),
      );
    new Setting(containerEl)
      .setName("Your handle")
      .setDesc("How you appear in assignees, comments and activity (agents appear as agent:<id>).")
      .addText((t) =>
        t.setPlaceholder(p.me).setValue(p.settings.me).onChange(async (v) => {
          p.settings.me = v.trim();
          await p.saveSettings();
        }),
      );
    new Setting(containerEl).setName("Show status bar").addToggle((t) =>
      t.setValue(p.settings.showStatusBar).onChange(async (v) => {
        p.settings.showStatusBar = v;
        await p.saveSettings();
        p.changed();
      }),
    );

    if (!p.ready) {
      new Setting(containerEl).setName("Workspace not initialised").addButton((b) =>
        b.setButtonText("Create workspace").setCta().onClick(async () => {
          await p.initWorkspace(false);
          this.display();
        }),
      );
      return;
    }

    const ws = p.ws;
    const cfg = ws.config;
    const save = async () => {
      await ws.saveConfig();
      p.changed();
    };

    new Setting(containerEl).setName("Team").setHeading();
    new Setting(containerEl)
      .setName("Issue key")
      .setDesc("Prefix for new issue ids (existing issues keep theirs).")
      .addText((t) =>
        t.setValue(cfg.key).onChange(async (v) => {
          const k = v.trim().toUpperCase().replace(/[^A-Z]/g, "");
          if (k) {
            cfg.key = k;
            await save();
          }
        }),
      );
    new Setting(containerEl)
      .setName("Members")
      .setDesc("Other humans, comma separated.")
      .addText((t) =>
        t.setValue(cfg.members.join(", ")).onChange(async (v) => {
          cfg.members = v.split(",").map((s) => s.trim()).filter(Boolean);
          await save();
        }),
      );
    new Setting(containerEl)
      .setName("Agent lease (minutes)")
      .setDesc("How long an agent's claim lasts without a heartbeat before others may take the issue.")
      .addText((t) =>
        t.setValue(String(cfg.leaseMinutes)).onChange(async (v) => {
          const n = Number(v);
          if (n > 0) {
            cfg.leaseMinutes = n;
            await save();
          }
        }),
      );

    new Setting(containerEl).setName("Agents").setHeading();
    containerEl.createEl("p", {
      cls: "setting-item-description",
      text: "Launch command templates are used by “Copy launch command”; {prompt} is replaced with a shell-quoted prompt.",
    });
    cfg.agents.forEach((a, idx) => {
      new Setting(containerEl)
        .setName(`agent:${a.id}`)
        .addText((t) => t.setPlaceholder("Display name").setValue(a.name).onChange(async (v) => ((a.name = v), await save())))
        .addText((t) => t.setPlaceholder("claude {prompt}").setValue(a.command ?? "").onChange(async (v) => ((a.command = v), await save())))
        .addExtraButton((b) =>
          b.setIcon("trash").setTooltip("Remove").onClick(async () => {
            cfg.agents.splice(idx, 1);
            await save();
            this.display();
          }),
        );
    });
    let newId = "";
    new Setting(containerEl)
      .setName("Add agent")
      .addText((t) => t.setPlaceholder("id, e.g. cursor").onChange((v) => (newId = v.trim().toLowerCase())))
      .addButton((b) =>
        b.setButtonText("Add").onClick(async () => {
          if (!newId || cfg.agents.some((a) => a.id === newId)) return;
          cfg.agents.push({ id: newId, name: newId, command: `${newId} {prompt}` });
          await save();
          this.display();
        }),
      );

    new Setting(containerEl).setName("Statuses & labels").setHeading();
    new Setting(containerEl)
      .setName("Edit workflow")
      .setDesc(`Statuses (${cfg.statuses.map((s) => s.name).join(" → ")}) and label colors live in ${p.settings.folder}/sublinear.json.`)
      .addButton((b) => b.setButtonText("Open sublinear.json").onClick(() => p.openPath("sublinear.json")));
    new Setting(containerEl).setName("Agent setup").setHeading();
    new Setting(containerEl)
      .setName("Connect AI agents")
      .setDesc("Install the CLI, teach Claude Code and Codex about Sublinear, register the MCP server.")
      .addButton((b) => b.setButtonText("Open").setCta().onClick(() => p.openAgentSetup()));
  }
}
