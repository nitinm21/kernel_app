import fs from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "@/lib/sweeps";

/** Serve saved screenshots from the data directory. Only JPEG files under data/sweeps are allowed. */
export async function GET(_req: Request, ctx: RouteContext<"/api/evidence/[...path]">) {
  const { path: parts } = await ctx.params;
  if (parts[0] !== "sweeps" || parts.some((p) => !/^[\w.-]+$/.test(p) || p.includes("..")) || !parts.at(-1)!.endsWith(".jpg")) {
    return new Response("Not found", { status: 404 });
  }
  const file = path.join(DATA_DIR, ...parts);
  try {
    const buf = await fs.readFile(file);
    return new Response(new Uint8Array(buf), {
      headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=31536000, immutable" },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
