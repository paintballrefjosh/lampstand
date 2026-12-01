import { forwardToApi } from "@/lib/api";

export async function POST(req: Request) {
  return forwardToApi(req, "/api/v1/propresenter/trigger");
}
