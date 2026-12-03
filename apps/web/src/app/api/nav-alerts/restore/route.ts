import { NextResponse, type NextRequest } from "next/server";
import { apiFetch } from "@/lib/api";

export async function POST(req: NextRequest) {
  const res = await apiFetch("/api/v1/nav-alerts/restore", { method: "POST", body: await req.text(), headers: { "content-type": "application/json" } });
  return new NextResponse(await res.text(), {
    status: res.status,
    headers: { "content-type": res.headers.get("content-type") ?? "application/json" },
  });
}
