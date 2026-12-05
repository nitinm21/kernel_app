import { after } from "next/server";
import { HOSTED, hostedWork, selfOrigin, workSecret } from "@/lib/hosted";

// One state search, plus the judge, must fit in one function call.
export const maxDuration = 300;

/**
 * Hosted engine only. Each call searches one queued state of a sweep in the background, then asks
 * for the next call. Only the app calls this route, with a secret that outside visitors do not have.
 */
export async function POST(request: Request) {
  if (!HOSTED || request.headers.get("x-work-secret") !== workSecret()) return new Response("Not found", { status: 404 });
  const body = (await request.json().catch(() => null)) as { id?: string } | null;
  if (!body?.id) return Response.json({ error: "Send a sweep id." }, { status: 400 });
  const id = body.id;
  const origin = selfOrigin(request.url);
  after(() => hostedWork(id, origin).catch((e) => console.error("worker failed", id, e)));
  return Response.json({ accepted: true }, { status: 202 });
}
