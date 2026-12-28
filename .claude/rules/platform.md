---
paths:
  - "apps/{api,web}/Dockerfile"
  - "services/monitor/Dockerfile"
  - "**/.dockerignore"
  - "apps/web/entrypoint.sh"
  - "apps/web/next.config.mjs"
  - "apps/web/src/proxy.ts"
  - "infra/caddy/Caddyfile"
  - "apps/web/src/lib/{auth,load-module-settings}.ts"
  - "apps/api/src/{net,settings,propresenter,planning-center}/**"
  - "packages/shared/src/{contact-host,settings}.ts"
  - "apps/web/src/components/{module-settings,settings-form}.tsx"
  - "apps/web/src/app/**/settings/**"
  - "apps/api/test/{outbound,contact-host,settings}*"
  - "apps/api/test/lan-address.ts"
  - "apps/api/test/compose-networks.test.ts"
  - "infra/docker-compose*.yml"
  - "apps/api/src/updates/**"
  - "apps/api/test/update*"
  - "apps/web/src/app/admin/updates/**"
  - "packages/shared/src/{updates,version}.ts"
---

# Containers, page policy, module settings, outbound connections, public origin

Binding rules for this area, as binding as [CLAUDE.md](../../CLAUDE.md). Keep this current, and keep `paths` above covering the area's files.
A reference such as "see ## Search" means the section of that name in CLAUDE.md or in the rules file its index lists.

## Containers and the page policy

- The api, web and monitor images run as the unprivileged `node` user on `node:22-alpine`. Nothing writes under `/app`
  except the web's `.next/cache`. The IPAM/monitor ping works unprivileged through Docker's default
  `net.ipv4.ping_group_range`; `NET_RAW` stays in compose for runtimes that restrict that. A new feature that
  writes to the container filesystem must use `/tmp`, an S3 key or the database.
- **The bundled CockroachDB outside a cluster has no password** (`--insecure` ignores one), so the `database` network is what
  protects it (2026-12-27): only the cockroach services, api, web, monitor and updater are on it. A new service stays off it unless it
  needs the database, and then joins `HAS_THE_DATABASE` in `compose-networks.test.ts`. `db-s3.sh` puts the database on Garage's network
  for the length of a run (Cockroach reads and writes its backups itself). A cluster's database is on `internal`: it has certificates.
  Test harnesses that make a project's networks beforehand make both. An ordinary bridge, not `internal: true`: that would close the
  loopback admin UI and the way to an external store.
- **Every `FROM` is `tag@sha256:digest` and every `pip install` is `--require-hashes`** (test images and CI too; Scorecard's
  Pinned-Dependencies check). Never a fallback without hashes: until 2026-12-14 the vision image ran
  `pip install --require-hashes ... 2>/dev/null || pip install -r ...` over an unpinned file, so every build took whatever was newest.
  Hashed requirement files are made with `uv pip compile --generate-hashes --exclude-newer <two weeks back>` (the command is at the top
  of `services/vision/requirements.txt`); a new Dockerfile folder goes into the `docker` list in `.github/dependabot.yml`.
- **Images named in the compose files carry one exact version, the same everywhere** (`pinned-images.test.ts`); Dependabot proposes new
  Caddy and Meilisearch versions, never CockroachDB (cluster.md says why).
- **Image layers are ordered by how often they change** (reworked 2026-10-24; a one-line api edit used to write a 166 MB layer, web 82 MB,
  and the monitor reinstalled its dependencies on every build). Rules: (1) production dependencies come from a stage that sees only
  manifests and the lockfile (api: `proddeps`, `pnpm deploy` of the manifests; monitor: `pnpm install --prod` before any code is copied),
  so that layer changes only with a dependency. (2) `@lampstand/shared` is built in its own stage (`shared-build`) in all three images, and
  the api puts the built package over the stub `pnpm deploy` leaves in `node_modules/.pnpm/@lampstand+shared@file+packages+shared/` (a
  `require.resolve` RUN fails the build if pnpm ever names that directory differently). (3) The web ships `standalone/node_modules` as
  its own layer, apart from the server code. (4) **`ARG BUILD_ID` goes after the last `RUN` of a runner stage**: the id changes every
  commit, and an ARG is part of the cache key of every RUN below it. (5) `next build` keeps `.next/cache` in a BuildKit cache mount
  (`next-build-cache`, `sharing=locked`); the output was compared with and without it and differs only where the build id is embedded.
  Do NOT cache the api's `dist` or `tsbuildinfo` the same way: tsc's incremental emit would keep stale files from deleted sources, and
  two nodes would then build different images from one commit. (6) `apps/api/test` and the web `*.test.ts(x)` are in `.dockerignore`, so
  editing a test rebuilds nothing. A `docker builder prune` empties the Next cache (the next web build is cold, about 3 minutes).
  What is left in a web build (~2 minutes): compile ~35 s, type check ~26 s, build traces ~25 s, page data ~10 s. Measured with a
  throwaway compose file; there is no `docker buildx` on the dev host, so `docker build` does not work, only `docker compose build`.
- **Content-Security-Policy:** `apps/web/src/proxy.ts` gives every page a per-request script nonce
  (`script-src 'nonce-...' 'strict-dynamic'`, no `unsafe-eval`) and Next applies it to its scripts; the layout hands it
  to the theme bootstrap. Caddy sends a looser baseline on every response as well (the browser enforces both). **A new
  inline `<script>` must take the nonce** (read `x-nonce` from `headers()`); the smoke suite fails on a bare one.
  Styles stay `unsafe-inline`.
- `/api/v1/auth/providers/internal`, `/auth/verify-credentials`, `/users/ensure-default-group` and `/users/oauth-provision`
  are 404 at the proxy (and token-gated in the api); a new internal-only route belongs in Caddy's `@internal_only` matcher too.
- `/api/v1/metrics` (Prometheus) needs `site:admin`: scrape it with a read-only API token of an admin-group account. `/_next/image`
  is 404 at the proxy and `images.unoptimized` is set (the app never uses `next/image`; the optimizer had RCE advisories).

- **A module's own settings live in the module** (plan, decisions and per-module status: [docs/module-settings.md](../../docs/module-settings.md)). A page
  `/<module>/settings` is built from `ModuleSettingsPage` / `SettingsFormSection` (`components/module-settings.tsx`), `loadModuleSettings(settingKeysOf(category))`
  (a saved secret is `********` in every answer of `/settings`, for admins too, and writing that back keeps it) and the shared `SettingsForm` (saves to `/api/settings/save/<key>`, tests to `/api/settings/test/<target>`); the module's admin
  permission authorizes its category (`SETTING_CATEGORY_MANAGE_PERMISSION`) and the module page links to it for admins only. Done: Signage, Printers, ProPresenter,
  Livestreams, Planning Center (its people links are `/planning-center/links`), Help Desk (`/tickets/settings`: SLA targets and the mailbox; `/tickets/categories`), Wiki (`/wiki/settings`), Assistant (`/assistant/settings`, `/assistant/usage`), Checklists (the admin pages are `/checklists/manage/*`, a tab row), Monitoring (`/monitoring/settings` for checks, retention and alerts; `/monitoring/network/settings` UniFi, `/dns/settings`, `/ipam/settings`, `/monitoring/ups/settings`). **Do not add a module to `admin/settings/categories.ts` or the Admin menu**; Admin (hub, menu and settings list) is for site admins and site-wide settings only (site, auth, Google, Microsoft, SMTP, backups, attachments, home page defaults, retention, push, monthly report). Site settings is split into sections (`admin/settings/site/sections.ts`); a new `site` setting shows under General until a section lists its key. Never pass a lucide icon into a client component (a server page does that): keep the page shell server-rendered. Old `/admin/...` addresses
  redirect in `next.config.mjs`.
- **A connection test uses a saved secret only for the saved address** (SMTP, UniFi, DNS; 2026-12-26): with another address typed, the
  person types the secret too, or a test would hand it to that address. Test: `settings-secrets.test.ts`.
- **Outbound connections to an address an admin typed go through ONE guard** (reviewed 2026-11-15; before it, three hand-written checks had drifted apart
  and ProPresenter's host was pasted into a URL unchecked, so `api:3001/api/v1/readyz#` as the host would have made the dashboard fetch its own API).
  Pure rules in `packages/shared/src/contact-host.ts` (`contactHostProblem`, `contactUrlProblem`, `STACK_HOST_NAMES`; `blockedAddress` in
  `schemas/livestream.ts` parses IPv6 properly and unwraps mapped, IPv4-compatible, NAT64 and 6to4 forms) refuse this machine, link-local
  (cloud metadata), multicast and the stack's own containers, and are used at SAVE time (`validateSettingValue` for `propresenter.host`,
  `unifi.controller_url`, `dns.primary_url`, the mailbox host, alert destinations, livestream links). **The API connects only through
  `apps/api/src/net/outbound.ts`** (`outboundFetch`, `outboundAgent`, `assertOutboundHost`): its socket `lookup` judges the address it is really
  connecting to (no check-then-resolve-again gap, so DNS rebinding does not work), redirects are followed for a GET only (3 hops, each host
  checked) and never for anything else; **a redirect to another origin keeps only harmless headers** (`headersForRedirect`, so a connector's
  key never follows; the same host moving from http to https keeps them). A NEW connector that takes a host or URL from settings or a form uses it and gets a case in
  `validateSettingValue`; never `fetch(`${host}...`)`, and never build a URL by pasting a typed host into a string (`propresenterUrl` allows
  letters, digits, dots and dashes only). `allowShortNames` keeps `pp7-mac`-style one-word LAN names working for the connectors that always
  accepted them; the stack's container names stay refused by name. A fake device in a test must listen on `lanAddress()` (`test/lan-address.ts`),
  not 127.0.0.1. **A program the API runs that connects for itself** (yt-dlp, ffmpeg for livestreams) is given the guarded proxy
  (`net/guarded-proxy.ts`, `livestreamProxyUrl`: loopback only, every CONNECT and request judged by the same rules and `guardedLookup`,
  redirects handed back, never followed), so redirects, playlist entries and DNS rebinding are covered; the pre-check (`assertFetchableHost`)
  only gives the early, plain error. If the proxy cannot start, the program is not run. Until 2026-12-13 they had only the pre-check.
  **Still open:** attendance cameras (`cameras.service.ts`) run ffmpeg on RTSP, which no HTTP proxy carries, so they keep the pre-check
  alone. Tests: `outbound.test.ts`, `contact-host.test.ts`, `guarded-proxy.test.ts`, `alert-channels.test.ts`, smoke `alert-channels.mjs`.

## New version notice

Starting the upgrade from that page is separate: `.claude/rules/install-upgrade.md` and `docs/upgrade-gui.md`.

`apps/api/src/updates/`: the `update-check` cluster job (ticks every minute, checks when `updates.check_interval` has passed; 15 min to 30 d, default 6 h) reads `APP_VERSION` from `packages/shared/src/version.ts` on the
`master` branch of `updates.repository` (a full web address; public GitHub, GitLab or Gitea/Forgejo, `updates/source.ts`; no token, through `outboundFetch`, so one-word host names are refused) and, when it is newer, lists the commits
since this build's `BUILD_ID`. **The commit messages are the changelog an admin reads**, so write the title and body for them.
The result is in `job_state`; the `admin` group is told once per version (`system.update_available`), judged against the newest
version any live node runs. `/admin/updates` shows it. **Moving the version file, or changing the form of its
`export const APP_VERSION = "vN.N";` line, stops older installations seeing new versions.** It never installs anything. Tests:
`apps/api/test/updates.test.ts` (no network).

## Public origin / hostname handling

The app **does not bake any hostname into env or code**. It works at every URL
you can reach it on — `localhost:8100`, a LAN IP, `docker01.example.com:8100`,
behind an HTTPS LB — without any per-deployment config.

How it works end-to-end:
- Caddy listens on `:8100` and reverse-proxies to the upstream containers with
  `header_up Host {host}`, so `web` and `api` see the original `Host` header
  from the user's browser.
- Next.js standalone is the gotcha: it sets `req.url` from `HOSTNAME:PORT`
  (`0.0.0.0:3000`), not from the request's `Host` header. Auth.js builds OAuth
  callback URLs, sign-in redirects, and cookie domains from `req.url`, which
  would leak the bind address out to the browser and break every sign-in.
- The wrapper `withPublicOriginRewrite` in [apps/web/src/lib/auth.ts](../../apps/web/src/lib/auth.ts)
  intercepts every `/api/auth/*` request, rewrites `req.url` using
  `X-Forwarded-Host` (set by Caddy from the original Host) + `X-Forwarded-Proto`,
  and only then hands off to Auth.js. Result: the redirect/cookie/callback URL
  always matches the host the user actually typed.
- `AUTH_URL` and `APP_URL` are **intentionally unset** in `.env.example`. Setting
  them would override the dynamic detection and re-introduce the original bug.
  Only override if a proxy strips/rewrites both `Host` AND `X-Forwarded-Host`.

If you ever change the proxy or the way the Next standalone server starts:
re-test sign-in from **at least two different hostnames** (e.g. localhost and a
non-localhost domain) before merging. The smoke suite covers the localhost case;
the wrapper itself is non-trivial to unit-test, but the symptom — being
redirected to `http://0.0.0.0:3000/` — is obvious in the browser address bar.
