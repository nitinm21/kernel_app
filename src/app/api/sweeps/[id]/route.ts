import { connection } from "next/server";
import { canRun, denied, forViewer } from "@/lib/access";
import { selfOrigin } from "@/lib/hosted";
import { cancelSweep, getSweep } from "@/lib/sweeps";

export async function GET(request: Request, ctx: RouteContext<"/api/sweeps/[id]">) {
  await connection();
  const { id } = await ctx.params;
  const sweep = await getSweep(id, selfOrigin(request.url));
  if (!sweep) return Response.json({ error: "No sweep with that id." }, { status: 404 });
  return Response.json(forViewer(sweep, request));
}

export async function DELETE(request: Request, ctx: RouteContext<"/api/sweeps/[id]">) {
  if (!canRun(request)) return denied();
  const { id } = await ctx.params;
  return Response.json({ canceled: await cancelSweep(id) });
}
