import { connection } from "next/server";
import { loadRegistries } from "@/lib/sweeps";

export async function GET() {
  await connection();
  return Response.json(loadRegistries());
}
