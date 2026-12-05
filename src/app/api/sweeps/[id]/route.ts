import { connection } from "next/server";
import { cancelSweep, getSweep } from "@/lib/sweeps";

export async function GET(_req: Request, ctx: RouteContext<"/api/sweeps/[id]">) {
  await connection();
  const { id } = await ctx.params;
  const sweep = await getSweep(id);
  if (!sweep) return Response.json({ error: "No sweep with that id." }, { status: 404 });
  return Response.json(sweep);
}

export async function DELETE(_req: Request, ctx: RouteContext<"/api/sweeps/[id]">) {
  const { id } = await ctx.params;
  return Response.json({ canceled: cancelSweep(id) });
}
