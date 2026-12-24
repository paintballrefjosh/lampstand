import { forwardToApi } from "@/lib/api";

const forward = (req: Request) => forwardToApi(req, "/api/v1/propresenter/machines");
export { forward as GET, forward as POST };
