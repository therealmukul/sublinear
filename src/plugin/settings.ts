import { PluginSettingTab, Setting, type App } from "obsidian";
import type SublinearPlugin from "./main";

export interface SublinearSettings {
  folder: string;
  /** Your handle in comments and activity logs. */
  me: string;
}

export const DEFAULT_SETTINGS: SublinearSettings = {
  folder: "Sublinear",
  me: "",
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
      .setDesc("How you appear in comments and activity.")
      .addText((t) =>
        t.setPlaceholder(p.me).setValue(p.settings.me).onChange(async (v) => {
          p.settings.me = v.trim();
          await p.saveSettings();
        }),
      );
    if (!p.ready) {
      new Setting(containerEl).setName("Workspace not initialised").addButton((b) =>
        b.setButtonText("Create workspace").setCta().onClick(async () => {
          await p.initWorkspace();
          this.display();
        }),
      );
      return;
    }

    new Setting(containerEl).setName("Agent setup").setHeading();
    new Setting(containerEl)
      .setName("Connect AI agents")
      .setDesc(`Install the CLI, teach Claude Code and Codex about Sublinear, register the MCP server. Agent launch commands and label colors live in ${p.settings.folder}/sublinear.json.`)
      .addButton((b) => b.setButtonText("Open").setCta().onClick(() => p.openAgentSetup()));
  }
}
