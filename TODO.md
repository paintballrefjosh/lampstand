# To do

## NestJS 12: checks still open

The upgrade is on `master` (PR #40, merged 2026-12-03).

- [ ] Check live updates (WebSocket) for a signed-in user
- [ ] Run a full stack on YugabyteDB, or decide not to (only migrations and some database tests were run there)

## More home page looks

Added 2026-12-03. Six looks exist (`apps/web/src/app/home/looks/`); rules under "Home page looks" in
`.claude/rules/ui.md`.

- [x] A neon look (built 2026-12-09)
- [x] A Matrix-style look (built 2026-12-09)
- [x] Each needs light and dark versions that pass the contrast check, including these two (decide what a light
      neon or Matrix look is), with motion only when the person has not asked for reduced motion

Other ideas, suggested and not yet chosen:

- Departure board: split-flap rows for services, tickets and alerts; suits a lobby or office screen
- Sunday bulletin: a printed order-of-service layout, calm and very readable
- Blueprint: a floor plan of the building with problems marked in their rooms (needs room positions, so larger)
- Church year: colors that follow the liturgical season

## Signage: left to try on hardware

Built 2026-12-07 (see `docs/signage.md`, "Screen checks, thumbnails, sound, resolution and the floor plan"), tested only with unit tests and simulated Pis.

- [ ] Sound out of a real TV over HDMI, and the volume/mute
- [ ] Per-screen resolution: a TV that does not accept the forced mode
- [ ] Lifting the read-only root from Apply settings on a real Pi
- [ ] Screen thumbnails and the red screen check on a real wall
- [ ] Floor plan in a browser (drag and drop, keyboard, axe sweep at 390 px)

## mdadm detail and ProPresenter playlists: left to try

Built 2026-12-07. mdadm: built-in `mdadm-detail` (see `docs/service-monitoring.md`, "mdadm detail"). ProPresenter: the "Playlist" view on `/propresenter` (read only).

- [ ] mdadm: run `mdadm-detail` on the real server with passwordless sudo, and check the member and serial columns against `mdadm --detail`
- [ ] mdadm: a degraded and a rebuilding array on a throwaway array (only a made-up output was tested), never the real server
- [ ] SMART: the template is built (`smart`, 2026-12-22, made-up outputs only): run it on the real server and compare with `smartctl -a`, including a sleeping disk
- [ ] ProPresenter: open the Playlist view against the real ProPresenter (the parsers follow the published API, not a capture): playlist tree, items, the arrangement per item
- [ ] ProPresenter: thumbnails of an item that is not active use the presentation's own picture numbers; check they match what the item plays
- [ ] ProPresenter, with someone watching: does triggering a playlist item (`/v1/playlist/{playlist}/{index}/trigger`) keep ProPresenter in the playlist? If so, offer jumping to the start of an item. Commands there are GETs: never try one without the operator's go-ahead (21.4.2)
- [ ] ProPresenter: decide about remote extras: clear single layers, timers, macros, looks, stage messages

## Decide: keep "mdadm-detail" separate, or merge it into "mdadm"

Added 2026-12-07. Built as a separate built-in so existing services keep running only `cat /proc/mdstat`: built-ins are looked up live, so adding the `sudo -n` command to the existing template would have run it on current hosts without anyone confirming it.

- [ ] Review and decide. Keep two templates (nothing changes for current hosts; people must pick the detail one and confirm the command), or merge into one (one template to choose, but needs a way to ask people to confirm the new command on existing services first, and `BUILTIN_TEMPLATE_VERSION` is already 5)
- [ ] If merged: remove `mdadm-detail` from `builtins.ts`, move its collector into `mdadm`, and update `docs/service-monitoring.md`, `.claude/rules/monitoring.md` and `apps/api/test/service-mdadm-detail.test.ts`


## Upgrade the cluster from the web GUI

Explored 2026-12-08 (no code written). Modeled on Spindle's self-update (`paintballrefjosh/Spindle`, `docs/runbooks/self-update.md`):
a detector shows "update available", an admin clicks Roll out, and an agent outside the recreated services runs the upgrade.

- Reuse `scripts/upgrade.sh` and `scripts/upgrade-cluster.sh` (`--status`, `--check`, `--to <sha>`, `--rollback`); do not reimplement them.
- One small agent per node (Docker socket, repo mounted), coordinated through a `rollout` table: an ordered plan, each agent claims
  its step with a conditional UPDATE when the previous node is healthy. No SSH keys in containers.
- Main risk is the Docker socket (root on the host): the API only writes a request row, the agent accepts only a sha of the
  configured repo, `@SessionOnly`, re-auth or 2FA to start, off by default, Security overview check, audited.
- The agent must survive its own node's upgrade (kept out of the `api web monitor` swap set) and needs its own refresh step.
- Also needed: detector as a `ClusterJobs` job (GitHub address through `net/outbound.ts`, token encrypted), log chunks with a
  retention window and a `table-registry.ts` decision, MCP `route-rules.ts`, `install.sh` + `dry-run.sh`, `rebuild.sh`, compose files.
- Check that `upgrade.sh` runs cleanly with no terminal (`--yes`, `NO_COLOR`).
- Estimate: MVP single node about 4-5 days; cluster coordination +4-5; hardening and repo rules +3-4; tests +2-3. Likely a major bump.
- Open questions: is the GitHub repo public or private (token needed?); stage single node first (recommended); detector signal
  from CI status or from "images published to `IMAGE_REGISTRY`".

- [ ] Decide to proceed, then write `docs/upgrade-gui.md` as the design note

## Signage: playlist folders and permissions per folder or screen

Added 2026-12-16. To build later.

- [ ] Groups/folders for signage playlists
- [ ] Permissions per group/folder, so chosen people can change the schedules, media and playlists for specific TVs only
      (today the Signage module tier covers all of them)
