import { NextResponse, type NextRequest } from "next/server";
import { apiFetch } from "@/lib/api";

/** The footer's heartbeat: tells the API the person used the page, and returns how many people are online (admins only). */
export async function POST(req: NextRequest) {
  const res = await apiFetch("/api/v1/presence", { method: "POST", body: await req.text(), headers: { "content-type": "application/json" } });
  return new NextResponse(await res.text(), {
    status: res.status,
    headers: { "content-type": res.headers.get("content-type") ?? "application/json" },
  });
}
