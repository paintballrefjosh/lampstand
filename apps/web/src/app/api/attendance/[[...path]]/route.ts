import { NextResponse, type NextRequest } from "next/server";
import { apiFetch, streamToApi } from "@/lib/api";

/**
 * Proxy for /api/attendance[/...] to /api/v1/attendance[/...]; the API checks the permission on every route. Bytes pass through
 * as they are (a camera picture and a floor-plan picture are images) and a multipart upload is streamed on, not buffered.
 */
async function forward(req: NextRequest, ctx: { params: Promise<{ path?: string[] }> }) {
  const { path = [] } = await ctx.params;
  const search = req.nextUrl.searchParams.toString();
  const rest = path.length ? `/${path.map(encodeURIComponent).join("/")}` : "";
  const target = `/api/v1/attendance${rest}${search ? `?${search}` : ""}`;
  if (req.method === "POST" && (req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) return streamToApi(req, target);
  const init: RequestInit = { method: req.method };
  if (req.method !== "GET" && req.method !== "HEAD") {
    const body = await req.text();
    if (body) init.body = body;
  }
  const res = await apiFetch(target, init);
  const headers: Record<string, string> = { "content-type": res.headers.get("content-type") ?? "application/json" };
  for (const h of ["cache-control", "last-modified", "x-content-type-options", "content-disposition", "x-compose-info"]) {
    const v = res.headers.get(h);
    if (v) headers[h] = v;
  }
  return new NextResponse(await res.arrayBuffer(), { status: res.status, headers });
}

export const GET = forward;
export const POST = forward;
export const PUT = forward;
export const PATCH = forward;
export const DELETE = forward;
