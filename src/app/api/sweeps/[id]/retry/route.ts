import { canRun, denied } from "@/lib/access";
import { selfOrigin } from "@/lib/hosted";
import { retryStates } from "@/lib/sweeps";
import type { BrowserMode } from "@/lib/types";

/**
 * Run chosen states of a finished sweep again with the given browser mode.
 * With assist=true the agent pauses at a CAPTCHA, a block, or a login wall and a person takes the browser.
 */
export async function POST(request: Request, ctx: RouteContext<"/api/sweeps/[id]/retry">) {
  if (!canRun(request)) return denied();
  const { id } = await ctx.params;
  let body: { states?: string[]; mode?: string; assist?: boolean };
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Send a JSON body with states and mode." }, { status: 400 });
  }
  if (!Array.isArray(body.states) || !body.states.length) {
    return Response.json({ error: "Name at least one state to retry." }, { status: 400 });
  }
  const mode: BrowserMode = body.mode === "direct" ? "direct" : "stealth";
  try {
    return Response.json(await retryStates(id, body.states.slice(0, 50), mode, body.assist === true, selfOrigin(request.url)));
  } catch (e) {
    return Response.json({ error: (e as Error).message }, { status: 409 });
  }
}
