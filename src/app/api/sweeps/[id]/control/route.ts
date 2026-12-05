import { canRun, denied } from "@/lib/access";
import { controlRun } from "@/lib/sweeps";

/** Take the browser of a running state, hand it back to the agent, or end the run. */
export async function POST(request: Request, ctx: RouteContext<"/api/sweeps/[id]/control">) {
  if (!canRun(request)) return denied();
  const { id } = await ctx.params;
  let body: { abbr?: string; action?: string };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Send a JSON body with abbr and action." }, { status: 400 });
  }
  const action = body.action;
  if (!body.abbr || (action !== "take" && action !== "handback" && action !== "end")) {
    return Response.json({ error: "action must be take, handback, or end." }, { status: 400 });
  }
  const result = await controlRun(id, body.abbr, action);
  return Response.json(result, { status: result.ok ? 200 : 409 });
}
