import { connection } from "next/server";
import { sessionFor } from "@/lib/access";

/** What this visitor can do: replay only, or also run live searches. */
export async function GET(request: Request) {
  await connection();
  return Response.json(await sessionFor(request));
}
