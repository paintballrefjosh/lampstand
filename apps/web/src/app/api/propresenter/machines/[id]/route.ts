import { forwardToApi } from "@/lib/api";

async function forward(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  return forwardToApi(req, `/api/v1/propresenter/machines/${encodeURIComponent(id)}`);
}
export { forward as PATCH, forward as DELETE };
