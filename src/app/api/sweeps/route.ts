import { connection } from "next/server";
import { canRun, denied } from "@/lib/access";
import { selfOrigin } from "@/lib/hosted";
import { activeSweepId, listSweeps, startSweep } from "@/lib/sweeps";
import type { BrowserMode } from "@/lib/types";

export async function GET() {
  await connection();
  const [active, sweeps] = await Promise.all([activeSweepId(), listSweeps()]);
  return Response.json({ active, sweeps });
}

export async function POST(request: Request) {
  if (!canRun(request)) return denied();
  let body: { query?: string; mode?: string; states?: string[]; label?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Send a JSON body with a query." }, { status: 400 });
  }
  const mode: BrowserMode = body.mode === "stealth" ? "stealth" : "direct";
  try {
    const sweep = await startSweep({ query: body.query ?? "", mode, states: body.states, label: body.label ?? null }, selfOrigin(request.url));
    return Response.json(sweep, { status: 201 });
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 409 });
  }
}
