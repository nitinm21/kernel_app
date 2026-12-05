import fs from "node:fs/promises";
import path from "node:path";
import { HOSTED, hostedShot } from "@/lib/hosted";
import { DATA_DIR } from "@/lib/localFiles";

/** Serve saved screenshots. Only JPEG files of a sweep are allowed. */
export async function GET(_req: Request, ctx: RouteContext<"/api/evidence/[...path]">) {
  const { path: parts } = await ctx.params;
  if (parts[0] !== "sweeps" || parts.some((p) => !/^[\w.-]+$/.test(p) || p.includes("..")) || !parts.at(-1)!.endsWith(".jpg")) {
    return new Response("Not found", { status: 404 });
  }
  try {
    const buf = HOSTED ? await hostedShot(parts.join("/")) : await fs.readFile(path.join(DATA_DIR, ...parts));
    if (!buf) return new Response("Not found", { status: 404 });
    // A screenshot never changes, so the browser and the CDN can keep it. The store is then read once per file.
    return new Response(new Uint8Array(buf), {
      headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=31536000, s-maxage=31536000, immutable" },
    });
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
