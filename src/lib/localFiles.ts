import fs from "node:fs/promises";
import path from "node:path";
import type { RunResult } from "./types";

export const DATA_DIR = path.join(process.cwd(), "data");

/** Evidence storage on the local disk, under data/. Used by `next dev` on your machine and by the scripts. */
export function localFiles(relDir: string) {
  return {
    saveShot: async (rel: string, jpeg: Buffer) => {
      const file = path.join(DATA_DIR, rel);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, jpeg);
    },
    onDone: async (run: RunResult) => {
      const dir = path.join(DATA_DIR, relDir);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, "run.json"), JSON.stringify(run, null, 2));
    },
  };
}
