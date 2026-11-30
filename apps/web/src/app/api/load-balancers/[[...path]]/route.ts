import { forwardToApi } from "@/lib/api";

/**
 * Proxy for /api/load-balancers[/...] to /api/v1/load-balancers[/...]; the API checks the permission on every route
 * (docs/load-balancers.md). The body is relayed as it is; the API answers with JSON or an error body.
 */
async function forward(req: Request, ctx: { params: Promise<{ path?: string[] }> }) {
  const { path = [] } = await ctx.params;
  const rest = path.length ? `/${path.map(encodeURIComponent).join("/")}` : "";
  return forwardToApi(req, `/api/v1/load-balancers${rest}`);
}

export const GET = forward;
export const POST = forward;
export const PUT = forward;
export const PATCH = forward;
export const DELETE = forward;
