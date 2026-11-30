import { forwardToApi } from "@/lib/api";

/** Public site values for client pages (the temperature unit). Same allowlist as the API's public settings endpoint. */
export async function GET(req: Request) {
  return forwardToApi(req, "/api/v1/settings/public");
}
