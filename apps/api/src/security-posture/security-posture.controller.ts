import { BadRequestException, Body, Controller, Get, HttpCode, Post, Req } from "@nestjs/common";
import { z } from "zod";
import { PERMISSIONS, type ProxyTestReading } from "@lampstand/shared";
import { forwardedEntries, readProxyTest } from "../auth/client-ip";
import { RequirePermissions } from "../auth/permissions.decorator";
import { SessionOnly } from "../auth/session-only.decorator";
import { SecurityPostureService } from "./security-posture.service";

const proxyTestBody = z.object({ trustedProxies: z.string().max(10_000), strict: z.boolean() });

/** `GET /admin/security-posture`: the checks behind the admin Security overview. Session-only: it maps the site's weak spots. */
@Controller("admin/security-posture")
export class SecurityPostureController {
  constructor(private readonly posture: SecurityPostureService) {}

  @Get()
  @SessionOnly()
  @RequirePermissions(PERMISSIONS.SITE_ADMIN)
  get(@Req() req: { ip?: string; headers?: Record<string, string | string[] | undefined> }) {
    // The forwarded chain as it reached the API, so an admin can see which address their proxy adds (leftmost first; the
    // socket is Caddy or the web container and says nothing, so it is left out).
    const chain = forwardedEntries(req.headers?.["x-forwarded-for"]);
    return this.posture.report(new Date(), { yourAddress: req.ip ?? null, yourChain: chain });
  }

  /** The "Test proxy settings" button: the two values in the form, tried on this request. Saves nothing, so it is not audited. */
  @Post("proxy-test")
  @HttpCode(200)
  @SessionOnly()
  @RequirePermissions(PERMISSIONS.SITE_ADMIN)
  proxyTest(@Body() body: unknown, @Req() req: { headers?: Record<string, string | string[] | undefined> }): ProxyTestReading {
    const parsed = proxyTestBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return readProxyTest(parsed.data, forwardedEntries(req.headers?.["x-forwarded-for"]));
  }
}
