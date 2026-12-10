import { normalizePath, type App } from "obsidian";
import type { SublinearFs } from "../core/store";

/** SublinearFs over the vault adapter, rooted at the plugin's workspace folder. */
export class ObsidianFs implements SublinearFs {
  constructor(private app: App, public folder: string) {}

  full(p: string): string {
    return normalizePath(p ? `${this.folder}/${p}` : this.folder);
  }

  read(p: string) {
    return this.app.vault.adapter.read(this.full(p));
  }

  async write(p: string, data: string) {
    const path = this.full(p);
    const dir = path.split("/").slice(0, -1).join("/");
    if (dir && !(await this.app.vault.adapter.exists(dir))) await this.app.vault.adapter.mkdir(dir);
    // Prefer the Vault API for files Obsidian knows about so open editors update cleanly.
    const file = this.app.vault.getFileByPath(path);
    if (file) await this.app.vault.modify(file, data);
    else await this.app.vault.adapter.write(path, data);
  }

  async createExclusive(p: string, data: string) {
    if (await this.app.vault.adapter.exists(this.full(p))) return false;
    await this.write(p, data);
    return true;
  }

  exists(p: string) {
    return this.app.vault.adapter.exists(this.full(p));
  }

  async list(dir: string) {
    const path = this.full(dir);
    if (!(await this.app.vault.adapter.exists(path))) return [];
    const res = await this.app.vault.adapter.list(path);
    return res.files.map((f) => f.split("/").pop()!);
  }

  async mkdir(dir: string) {
    const path = this.full(dir);
    if (!(await this.app.vault.adapter.exists(path))) await this.app.vault.adapter.mkdir(path);
  }
}
