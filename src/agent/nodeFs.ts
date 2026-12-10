import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { SublinearFs } from "../core/store";

/** SublinearFs over the real filesystem, rooted at the workspace folder. */
export class NodeFs implements SublinearFs {
  constructor(public root: string) {}

  private abs(p: string) {
    return path.join(this.root, p);
  }

  read(p: string) {
    return fs.readFile(this.abs(p), "utf8");
  }

  async write(p: string, data: string) {
    const target = this.abs(p);
    await fs.mkdir(path.dirname(target), { recursive: true });
    // Atomic replace so Obsidian (or another agent) never reads a half-written file.
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, data, "utf8");
    await fs.rename(tmp, target);
  }

  async createExclusive(p: string, data: string) {
    try {
      await fs.mkdir(path.dirname(this.abs(p)), { recursive: true });
      await fs.writeFile(this.abs(p), data, { encoding: "utf8", flag: "wx" });
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw e;
    }
  }

  async exists(p: string) {
    try {
      await fs.access(this.abs(p));
      return true;
    } catch {
      return false;
    }
  }

  async list(dir: string) {
    try {
      return (await fs.readdir(this.abs(dir), { withFileTypes: true }))
        .filter((d) => d.isFile())
        .map((d) => d.name);
    } catch {
      return [];
    }
  }

  async mkdir(dir: string) {
    await fs.mkdir(this.abs(dir), { recursive: true });
  }
}
