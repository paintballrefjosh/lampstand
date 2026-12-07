# To do

## NestJS 12: checks still open

The upgrade is on `master` (PR #40, merged 2026-12-03).

- [ ] Check live updates (WebSocket) for a signed-in user
- [ ] Run a full stack on YugabyteDB, or decide not to (only migrations and some database tests were run there)

## More home page looks

Added 2026-12-03. Six looks exist (`apps/web/src/app/home/looks/`); rules under "Home page looks" in
`.claude/rules/ui.md`.

- [ ] A neon look
- [ ] A Matrix-style look
- [ ] Each needs light and dark versions that pass the contrast check, including these two (decide what a light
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
- [ ] mdadm: SMART disk health as its own template (needs `smartmontools` and root); the last consistency-check time is not readable from mdadm
- [ ] ProPresenter: open the Playlist view against the real ProPresenter (the parsers follow the published API, not a capture): playlist tree, items, the arrangement per item
- [ ] ProPresenter: thumbnails of an item that is not active use the presentation's own picture numbers; check they match what the item plays
- [ ] ProPresenter, with someone watching: does triggering a playlist item (`/v1/playlist/{playlist}/{index}/trigger`) keep ProPresenter in the playlist? If so, offer jumping to the start of an item. Commands there are GETs: never try one without the operator's go-ahead (21.4.2)
- [ ] ProPresenter: decide about remote extras: clear single layers, timers, macros, looks, stage messages

## Decide: keep "mdadm-detail" separate, or merge it into "mdadm"

Added 2026-12-07. Built as a separate built-in so existing services keep running only `cat /proc/mdstat`: built-ins are looked up live, so adding the `sudo -n` command to the existing template would have run it on current hosts without anyone confirming it.

- [ ] Review and decide. Keep two templates (nothing changes for current hosts; people must pick the detail one and confirm the command), or merge into one (one template to choose, but needs a way to ask people to confirm the new command on existing services first, and `BUILTIN_TEMPLATE_VERSION` is already 5)
- [ ] If merged: remove `mdadm-detail` from `builtins.ts`, move its collector into `mdadm`, and update `docs/service-monitoring.md`, `.claude/rules/monitoring.md` and `apps/api/test/service-mdadm-detail.test.ts`

