import { createHash, timingSafeEqual } from "node:crypto";
import { DAILY_RUN_LIMIT, HOSTED, runsLeftToday } from "./hosted";
import type { Sweep } from "./types";

/**
 * Who can start browsers.
 *
 * On your machine, anyone who can open the app. On the hosted app a live search spends the owner's
 * Kernel and OpenAI credit, and a takeover gives the visitor a real remote browser. So when
 * ACCESS_CODE is set, only visitors who open the invite link (/?k=<code>) can run searches. All
 * other visitors can look at and replay every stored sweep.
 */

const digest = (s: string) => createHash("sha256").update(s).digest();

export function canRun(request: Request): boolean {
  if (!HOSTED) return true;
  // Preview deployments sit behind Vercel's login, so workers cannot call them. Live runs are for production.
  if (process.env.VERCEL === "1" && process.env.VERCEL_ENV !== "production") return false;
  const code = process.env.ACCESS_CODE;
  if (!code) return true;
  const given = request.headers.get("x-access-code") ?? "";
  return given.length > 0 && timingSafeEqual(digest(given), digest(code));
}

export function denied(): Response {
  return Response.json(
    { error: "Live searches on this hosted demo need an invite link. You can replay every finished sweep without one.", reason: "Live control needs an invite link." },
    { status: 403 },
  );
}

/** The address of a live browser lets its holder control it. Visitors without the code never receive it. */
export function forViewer(sweep: Sweep, request: Request): Sweep {
  if (canRun(request)) return sweep;
  const runs = Object.fromEntries(Object.entries(sweep.runs).map(([abbr, run]) => [abbr, run.liveViewUrl ? { ...run, liveViewUrl: null } : run]));
  return { ...sweep, runs };
}

export interface Session {
  /** True when the app runs on the hosted store. */
  hosted: boolean;
  /** True when this visitor can start searches and take over browsers. */
  canRun: boolean;
  /** State searches the hosted app can still start today, or null when there is no limit. */
  runsLeftToday: number | null;
  dailyRunLimit: number | null;
}

export async function sessionFor(request: Request): Promise<Session> {
  if (!HOSTED) return { hosted: false, canRun: true, runsLeftToday: null, dailyRunLimit: null };
  return { hosted: true, canRun: canRun(request), runsLeftToday: await runsLeftToday().catch(() => null), dailyRunLimit: DAILY_RUN_LIMIT };
}
