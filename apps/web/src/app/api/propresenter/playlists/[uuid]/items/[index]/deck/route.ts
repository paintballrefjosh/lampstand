import { forwardToApi } from "@/lib/api";

export async function GET(req: Request, ctx: { params: Promise<{ uuid: string; index: string }> }) {
  const { uuid, index } = await ctx.params;
  return forwardToApi(req, `/api/v1/propresenter/playlists/${encodeURIComponent(uuid)}/items/${encodeURIComponent(index)}/deck`);
}
