import { NextResponse, type NextRequest } from "next/server";
import { forwardToApi } from "@/lib/api";

const ALLOWED = new Set(["next", "previous", "clear"]);

export async function POST(req: NextRequest, ctx: { params: Promise<{ action: string }> }) {
  const { action } = await ctx.params;
  if (!ALLOWED.has(action)) {
    return NextResponse.json({ message: "unknown action" }, { status: 400 });
  }
  return forwardToApi(req, `/api/v1/propresenter/${action}`);
}
