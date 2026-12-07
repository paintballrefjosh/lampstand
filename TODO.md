# To do

## NestJS 12: checks still open

The upgrade is on `master` (PR #40, merged 2026-12-03).

- [ ] Check live updates (WebSocket) for a signed-in user
- [ ] Run a full stack on YugabyteDB, or decide not to (only migrations and some database tests were run there)

## Monitor mdadm software RAID in more detail

The built-in template "Linux software RAID (mdadm)" (`packages/shared/src/service-monitoring/builtins.ts`) covers what
`/proc/mdstat` shows (PR #40). One real server uses mdadm.

**Needs a decision first:** the `mdadm --detail` view is not built. Sudo commands run as `sudo -n sh -c ...`, so any
sudoers rule for them grants full root, and the page shows one members table per service.

- [ ] **Wanted:** show the detail from `sudo mdadm --detail /dev/mdX` for every array: state, array size, active,
      working, failed and spare disk counts, rebuild status, last update time, and the table of member disks
      with each one's state
- [ ] It needs root, and templates can only use `sudo -n`: the host login needs passwordless sudo for it (document
      the narrowest sudoers rule that works). Without that, keep showing the `/proc/mdstat` figures and say what
      is missing
- [ ] Consider `mismatch_cnt`, and find where the last consistency check time can be read (`--detail` does not
      report it)
- [ ] Consider disk health (SMART) as its own template: needs `smartmontools` and root
- [ ] Still needed for tests: degraded, rebuilding, spare and failed examples (make those on a throwaway array,
      never on the real server). `State` can read `active` or `clean`
- [ ] Device names like `/dev/sdd` can change between boots: consider showing each disk's serial number, so the
      right physical drive is replaced
- [ ] A changed built-in command would run on existing services without confirmation (found while building).
      Check this before changing one again: bump `BUILTIN_TEMPLATE_VERSION`; SSH commands must be confirmed
- [ ] Check in the interface that a missing array alerts until it returns or the service is removed and added again

Real output of a healthy 5-disk RAID 5 is saved in `apps/api/test/fixtures/service-monitoring/`
(`mdadm-detail-raid5-healthy.txt`, `mdstat-raid5-healthy.txt`). Members are listed out of order, and the number in
brackets matches `Number` in `--detail`, not `RaidDevice`.

## ProPresenter: playlist view

Added 2026-11-30, to tackle later. The ProPresenter page shows the active presentation's slides
(`apps/web/src/app/propresenter/`); the next stage shows the whole playlist, as if sitting at ProPresenter.

- [ ] Playlist picker (playlists sit in folders), with every item in order: headers, media and audio items listed
- [ ] Each presentation's slides inline, in the arrangement that playlist item uses (`presentation_info`), following
      the live position
- [ ] Slides stay unclickable inside a playlist: every cue trigger in the API switches to the library copy and
      loses the arrangement (see the ProPresenter rules in `.claude/rules/church-apps.md`)
- [ ] Test first, with someone watching: does triggering a playlist item
      (`/v1/playlist/{playlist}/{index}/trigger`) keep ProPresenter in the playlist? If so, offer jumping to the
      start of an item
- [ ] Pictures for an item that is not active: thumbnails follow the presentation's own arrangement, so check the
      playlist thumbnail address (`/v1/playlist/{playlist}/{index}/thumbnail/{cue}`)
- [ ] Decide about remote extras, proposed with it: clear single layers, timers, macros, looks, stage messages
- Seen on ProPresenter 21.4.2; commands there are GETs, so never try one without the operator's go-ahead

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

