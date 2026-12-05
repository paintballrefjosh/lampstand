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
- Church year: colours that follow the liturgical season


## Update notices in the top-bar menus

Added 2026-12-05. A third "notice" level beside warnings and errors, perhaps a blue circle with a number. Today
`NavAlert.severity` is only `warning` or `critical` (`apps/api/src/nav-alerts/`; rules under "Menu alerts" in
`.claude/rules/ui.md`).

- [ ] Signage: Pis with an agent update. Only Pis that are online and reachable and are actively running an older
      agent (the device list already works out `agentOutOfDate`)
- [ ] Signage: Pis with OS updates waiting, under the same rule (the agent reports `osUpdatesPending`)
- [ ] Monitoring: infra hosts with software updates available, under the same rule (`updates.count`); never a
      host that is down, disabled or unread
- [ ] Decided: the number counts hosts or Pis with pending updates, never the total number of updates
- [ ] Decided: a Pi that will install its updates itself (automatic OS updates on) gets no menu notice. Its device
      page says so instead, for example "3 updates available, set to be installed automatically at <time>" (the
      next update window)

## Signage: check that screens are doing what the schedule says

Added 2026-12-05. Check whenever a schedule is running or should be running.

- [ ] For each screen in that time: the TV is on, the Pi is reporting, its content is up to date, and it has no
      issues
- [ ] Anything that does not match the expected state is raised as an error
- [ ] The Screens page highlights screens with issues in red
- [ ] Decided: a screen has a grace period after a start or a content change before it counts as an error,
      set by a Signage admin in Signage > Settings, default 5 minutes
- [ ] Decided: content that is still copying is a warning, not an error, and says that copying is in progress
- [ ] Decided: shown on the page and in the menu, plus a notification, like other monitoring alerts. Silent in
      maintenance mode, and not repeating what the offline watch has already sent

## Signage: floor plan tab

Added 2026-12-05. Another tab ("Floor plan" or similar): a 2D overhead view with the screens placed on it.

- [ ] Several buildings, each with several floors
- [ ] Upload a picture as the background of a floor
- [ ] Place screens on a floor by drag and drop (with a keyboard way to do the same)
- [ ] New tables need a backup decision, and the pictures must be included or skipped on purpose
- [ ] Proposed, not yet confirmed: screens with issues show in red here too

## Signage: smaller enhancements

Added 2026-12-05.

- [ ] Screen thumbnails on the Screens page, refreshed periodically (today a screenshot is taken one Pi at a time,
      from its device page)
- [ ] Make "settings applied" honest: the dashboard records settings as applied whatever the Pi managed to keep,
      and applying again does not lift the read-only overlay first (`docs/signage.md`)
- [ ] Sound from videos (design in `docs/signage.md`, asked for 2026-11-11)
- [ ] Per-screen resolution (lower priority, design in `docs/signage.md`)

## Monitoring: disk-full forecast

Added 2026-12-05.

- [ ] From the stored used and total bytes, estimate when a filesystem will be full (for example "`/mnt/md0` full
      in about 40 days"). Only the busiest filesystem's bytes are kept in the longer history
