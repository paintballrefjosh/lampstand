import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { FastifyAdapter, type NestFastifyApplication } from "@nestjs/platform-fastify";
import { Logger } from "@nestjs/common";
import fastifyCookie from "@fastify/cookie";
import fastifyMultipart from "@fastify/multipart";
import fastifyRateLimit from "@fastify/rate-limit";
import { MAX_ATTACHMENT_BYTES } from "@lampstand/shared";
import { AppModule } from "./app.module";
import { IoAdapter } from "@nestjs/platform-socket.io";
import { RateLimitService } from "./cluster/rate-limit.service";
import { rateLimitError } from "./cluster/rate-limit-error";
import { ClusterBus } from "./cluster/cluster-bus.service";
import { registerReadYourWrites } from "./cluster/read-your-writes";
import { SettingsService } from "./settings/settings.service";
import { trustProxyHop } from "./auth/client-ip";

const DEFAULT_RATE_LIMIT_PER_MIN = 1200;
// Floor so a mistyped setting (0, 5) can't lock every user out of the UI.
const MIN_RATE_LIMIT_PER_MIN = 60;

/**
 * Build the CORS origin checker. Same-origin (Caddy proxy) requests have no
 * Origin header and pass freely. Cross-origin requests are allowed if they
 * match the comma-separated APP_URL allowlist; otherwise rejected.
 *
 * Reflecting Origin with credentials (the previous default) lets any site on
 * the internet read the API as a logged-in user via fetch(). We don't do that.
 */
function buildCorsOrigin(): (origin: string | undefined, cb: (err: Error | null, allow: boolean) => void) => void {
  const raw = process.env.APP_URL?.trim();
  const allowlist = raw
    ? raw.split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean)
    : [];
  return (origin, cb) => {
    if (!origin) return cb(null, true); // same-origin / curl / server-to-server
    const normalized = origin.replace(/\/$/, "");
    if (allowlist.includes(normalized)) return cb(null, true);
    cb(null, false);
  };
}

async function bootstrap() {
  // Which forwarded address is the person's is the site admin's choice (Admin > Settings > Authentication, read live by
  // ClientIpPolicyService); trustProxyHop answers for each hop. Hop 0 (Caddy or the web container) is always trusted, so
  // X-Forwarded-Host/Proto are read exactly as with `trustProxy: true`.
  const adapter = new FastifyAdapter({ logger: false, trustProxy: trustProxyHop });
  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, {
    bufferLogs: true,
  });

  await app.register(fastifyCookie as never);
  // After a change, a request that lands on another node first waits for that node to hear of it
  // (see cluster/read-your-writes.ts). Only in a cluster.
  registerReadYourWrites(
    app.getHttpAdapter().getInstance() as never,
    app.get(ClusterBus),
    (process.env.DEPLOY_MODE ?? "").trim().toLowerCase() === "cluster",
  );
  await app.register(fastifyMultipart as never, {
    limits: {
      fileSize: MAX_ATTACHMENT_BYTES,
      files: 1, // controllers consume one file at a time
    },
  });

  // Must be added BEFORE the plugin is registered: @fastify/rate-limit reads `config.rateLimit` in its own onRoute
  // hook, and hooks run in the order they were added. Added after it (as until 2026-10-25), the plugin had already
  // passed each route by and these routes only ever had the general per-IP limit.
  // Stricter bucket for the auth endpoints — sign-in, TOTP verify, password
  // change, and the public password-reset endpoints (mail-bombing, token flooding). 10/minute/IP is enough for a clumsy user, way too few for online
  // password / 6-digit brute force (sign-in itself: 60, see below).
  app.getHttpAdapter().getInstance().addHook("onRoute", (route: { path?: string; config?: Record<string, unknown> }) => {
    const path = route.path ?? "";
    if (!route.config) route.config = {};
    if (
      path.includes("/auth/verify-credentials") ||
      path.includes("/auth/totp/") ||
      path.includes("/auth/tokens/request-reset") ||
      path.includes("/auth/tokens/consume") ||
      path.includes("/me/change-password") ||
      // These two check a password or a two-factor code before replacing the running software.
      path.includes("/admin/updates/start") ||
      path.includes("/admin/updates/rollback")
    ) {
      (route.config as { rateLimit?: { max: number; timeWindow: string; shared: boolean; skipOnError: boolean } }).rateLimit = {
        // Sign-in is judged mostly on FAILURES (per account and per address, in AuthController); this only caps a
        // burst, and is wider because a whole church can sign in from one address.
        max: path.includes("/auth/verify-credentials") ? 60 : 10,
        timeWindow: "1 minute",
        shared: true,
        // These counters are the brute-force defense: if the database cannot
        // count a hit, refuse the request rather than let it through uncounted.
        skipOnError: false,
      };
    }
  });

  // Global rate limit per IP, from the `auth.rate_limit_per_minute` setting
  // (default 1200), read through SettingsService's cache so admins can change
  // it at /admin/settings without a restart. One page load fans out into ~15
  // API calls plus tab/tile polling, so the old fixed 300 tripped for a
  // fast-clicking user (and the e2e suite). This cap only stops runaway
  // loops; the /auth/* burst limit above is what deters credential / TOTP
  // brute-force.
  const settings = app.get(SettingsService);
  await app.register(fastifyRateLimit as never, {
    global: true,
    max: async () => {
      try {
        const raw = await settings.get("auth.rate_limit_per_minute");
        const n = typeof raw === "number" && Number.isFinite(raw) ? Math.trunc(raw) : DEFAULT_RATE_LIMIT_PER_MIN;
        return Math.max(MIN_RATE_LIMIT_PER_MIN, n);
      } catch {
        return DEFAULT_RATE_LIMIT_PER_MIN;
      }
    },
    timeWindow: "1 minute",
    // The general limit counts per node in memory; routes that set `shared` (the
    // auth ones above) count in the database so the limit holds across nodes.
    store: app.get(RateLimitService).storeClass(),
    // Allow per-route overrides via @nestjs route config.
    skipOnError: true,
    errorResponseBuilder: rateLimitError,
  });

  // Socket.IO's default in-process adapter: events for browsers on other nodes
  // travel through the database (ClusterBus), not a Redis pub/sub.
  app.useWebSocketAdapter(new IoAdapter(app));

  app.setGlobalPrefix("api/v1");
  // CORS: same-origin requests through the Caddy proxy (no Origin header)
  // pass freely. Cross-origin requests must match APP_URL (comma-separated
  // allowlist of full origins). We never reflect arbitrary origins with
  // credentials — that would turn a logged-in browser into a CSRF vector
  // for any site on the internet. To deliberately disable CORS, leave
  // APP_URL unset; only Caddy-proxied (same-origin) requests will succeed,
  // which is the right default for self-hosted single-tenant.
  app.enableCors({
    origin: buildCorsOrigin(),
    credentials: true,
  });

  // Run the modules' onModuleDestroy hooks on SIGTERM/SIGINT. Besides closing
  // things cleanly, this is how a stopping node releases its cluster leases and
  // heartbeat row so another node can take over at once (docs/multi-node.md)
  // instead of waiting out the lease TTL.
  app.enableShutdownHooks();

  const port = Number(process.env.PORT ?? 3001);
  await app.listen(port, "0.0.0.0");
  Logger.log(`API listening on :${port} (prefix /api/v1)`, "Bootstrap");
}

bootstrap().catch((err) => {
  // Fall back to console — Logger may not be initialized on bootstrap failure
  // eslint-disable-next-line no-console
  console.error("Bootstrap failed:", err);
  process.exit(1);
});
