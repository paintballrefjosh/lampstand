# To do

## Upgrade NestJS to version 12

Built 2026-11-30 on branch `todo-items` (not yet merged). NestJS 12 turned rate-limit refusals into 500s; fixed in
`apps/api/src/cluster/rate-limit-error.ts`. Smoke suite passed on a fresh throwaway install. Left: signed-in realtime
check, the full integration suite and a stack on YugabyteDB, closing PR #30 after merge.

Added 2026-11-28; planned for the week of 2026-11-30.

Move every `@nestjs/*` package together. Do **not** merge Dependabot PR #30: it bumps only
`@nestjs/platform-socket.io`, and the API then fails to start (`Cannot find module '@nestjs/common/internal'`)
although every CI check passes.

### Steps

- [x] Bump `common`, `core`, `platform-fastify`, `platform-socket.io`, `websockets`, `testing`, `cli` and
      `schematics` in `apps/api/package.json`, each to the newest version published at least two weeks earlier
- [x] Raise the root `engines.node` (now `>=20.11.0`): version 12 needs 20.19+ or 22.12+
- [x] Decide about `@nestjs/schematics` 12 wanting TypeScript 6 (peer warning only in the trial)
- [x] Read the migration guide: https://docs.nestjs.com/migration-guide
- [x] Build the Docker images, rebuild the dev stack, run the smoke and browser suites
- [ ] Check live updates (WebSocket) for a signed-in user
- [ ] Try YugabyteDB, or say that it was not tried
- [x] Group `@nestjs/*` in `.github/dependabot.yml` so future majors arrive as one pull request
- [ ] Close PR #30

### Trial on 2026-11-28

On a copy of `master` at 29e4430: the six libraries at 12.5.0, `cli` and `schematics` at 12.0.13, no code changes.

- Passed: typecheck, build, API unit tests (1249), CockroachDB integration tests (296, 9 skipped)
- The API started, `/api/v1/readyz` answered ok, 542 routes mapped (same as version 11)
- A WebSocket connection without a session was refused by our own sign-in check
- New peer warning: `@nestjs/schematics` expects `typescript >= 6`
- Not tried: Docker image, smoke and browser suites, signed-in realtime, YugabyteDB

## Infra host detail page: movable, resizable cards

Added 2026-11-28, built 2026-12-02 (see "Host page cards" in `.claude/rules/monitoring.md`; hiding was confirmed by building it, one layout per person for all hosts, kept in `infra_host_layouts`). Page: `apps/web/src/app/monitoring/infra/[id]/infra-detail-client.tsx`. Today the fixed
layout leaves awkward gaps.

- [x] Let each person move cards and change their sizes; close the gaps automatically
- [x] Hide cards (proposed, not yet confirmed): a list to bring hidden cards back and a "Reset layout";
      hiding never changes what is collected or alerted on
- [x] Decide where the layout is kept. Proposed: per person, saved in the database, one layout for all hosts
      (a host without a card's data leaves it out)
- [x] Single column on phones; moving, resizing and hiding must also work from the keyboard
- Starting point: the home tiles already use `react-grid-layout` 1.5.4 (`apps/web/src/app/dashboard-tiles/`)

## Temperature unit as a site setting

Built 2026-11-30 on branch `todo-items` (not yet merged). The signage device page showed Fahrenheit before; with the Celsius default it changes.

Added 2026-11-28. Temperatures show in Celsius only, which is not useful in North America.

- [x] Admin > Settings: site-wide Celsius / Fahrenheit switch (proposed default: Celsius, so upgrades change nothing)
- [x] Keep storing Celsius and convert only where shown
- [x] Apply it everywhere a temperature appears: the host page's value and chart, the signage device page and
      its "Running hot" warning; search for others

## Infra host detail page: real memory and disk figures

Built 2026-11-30 on branch `todo-items` (not yet merged). Docker hosts still have no host-level memory or disk figures (per container only).

Added 2026-11-28. A percentage alone is hard to judge, especially for memory.

- [x] Show used and total next to the percentage in the Memory and Disk headers (text is enough)
- [x] Show the same figures in the graphs' hover popups
- [x] Disk is the busiest filesystem: name the mount the figures belong to
- [x] Decided: going forward, bytes (used and total) are what is read and stored, and percentages are derived
      from them
- [x] Linux samples already hold `memory.usedBytes` / `totalBytes` and per-filesystem `usedBytes` / `sizeBytes`;
      check that the Windows, macOS, Docker and Proxmox collectors provide bytes too
- [x] Add bytes to the rollups (longer graph ranges), which keep only percentages today. Older data stays
      percentage only, so graphs and popups must handle that

## Monitor mdadm software RAID in more detail

Built 2026-11-30 on branch `todo-items` (not yet merged). Only the `/proc/mdstat` part. The `mdadm --detail` view is NOT built: sudo commands run as
`sudo -n sh -c ...`, so any sudoers rule for them grants full root, and the page shows one members table per service.
Also found: a changed built-in command would run on existing services without confirmation. A missing array alerts until
the service is removed and added again or the array returns (not verified in the interface).

Added 2026-11-28; one real server uses mdadm. A built-in template already exists, "Linux software RAID (mdadm)"
(`packages/shared/src/service-monitoring/builtins.ts`): it reads `/proc/mdstat` and shows each array's level,
disks working, disk map and rebuild progress, and alerts when working disks are fewer than the total.

Gaps. The first two were seen by running the template's pattern (in Python) over a made-up `/proc/mdstat`:

- [x] An **inactive** array is not read at all, so it drops off the list without an alert
- [x] RAID 0 (and linear) arrays are not read at all
- [x] A disk marked failed `(F)` while the array still counts as complete raises nothing (a spare took over)
- [x] Alert when an array that was there before is gone
- [x] Without root, show each member disk from `/proc/mdstat` (name, spare or failed), rebuild speed and time left
- [ ] **Wanted:** show the detail from `sudo mdadm --detail /dev/mdX` for every array: state, array size, active,
      working, failed and spare disk counts, rebuild status, last update time, and the table of member disks
      with each one's state
- [ ] It needs root, and templates can only use `sudo -n`: the host login needs passwordless sudo for it (document
      the narrowest sudoers rule that works). Without that, keep showing the `/proc/mdstat` figures and say what
      is missing
- [ ] Consider `mismatch_cnt`, and find where the last consistency check time can be read (`--detail` does not
      report it)
- [ ] Consider disk health (SMART) as its own template: needs `smartmontools` and root
- [x] Real `mdadm --detail` output of a healthy 5-disk RAID 5 saved (host name and UUID replaced):
      `apps/api/test/fixtures/service-monitoring/mdadm-detail-raid5-healthy.txt`
- [x] Real `/proc/mdstat` of the same array saved: `mdstat-raid5-healthy.txt` (same folder). Members are listed
      out of order, and the number in brackets matches `Number` in `--detail`, not `RaidDevice`
- [ ] Still needed for tests: degraded, rebuilding, spare and failed examples (make those on a throwaway array,
      never on the real server). `State` can read `active` or `clean`
- [ ] Device names like `/dev/sdd` can change between boots: consider showing each disk's serial number, so the
      right physical drive is replaced
- [ ] Changing a built-in template's commands: bump `BUILTIN_TEMPLATE_VERSION`, and check what happens to
      services already added (SSH commands must be confirmed)

## Search the templates in "Add a service to monitor"

Built 2026-11-30 on branch `todo-items` (not yet merged).

Added 2026-11-28. Finding a template in the drop-down is hard. The popup is in
`apps/web/src/app/monitoring/infra/services/services-ui.tsx`.

- [x] Add a search box that narrows the templates as you type, matching name and description (so "raid"
      finds mdadm); likely a searchable list in place of the plain drop-down
- [x] Keep custom templates marked, and keep the "What runs on this host?" suggestions
- [x] Works from the keyboard with a labelled field (see the accessibility rules); update the browser test
      `service-monitoring.spec.ts`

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
