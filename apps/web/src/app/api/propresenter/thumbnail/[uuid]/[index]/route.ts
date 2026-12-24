import { apiFetch } from "@/lib/api";

/** A slide's picture: bytes, so not through `forwardToApi` (which reads text). */
export async function GET(req: Request, ctx: { params: Promise<{ uuid: string; index: string }> }) {
  const { uuid, index } = await ctx.params;
  const res = await apiFetch(`/api/v1/propresenter/thumbnail/${encodeURIComponent(uuid)}/${encodeURIComponent(index)}${new URL(req.url).search}`);
  const headers: Record<string, string> = { "content-type": res.headers.get("content-type") ?? "application/json", "x-content-type-options": "nosniff" };
  const cache = res.headers.get("cache-control");
  if (res.ok && cache) headers["cache-control"] = cache;
  return new Response(await res.arrayBuffer(), { status: res.status, headers });
}
