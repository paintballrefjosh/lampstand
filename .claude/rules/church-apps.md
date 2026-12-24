---
paths:
  - "apps/api/src/{assets,livestreams,signage,attendance}/**"
  - "services/vision/**"
  - "services/signage-agent/**"
  - "apps/web/src/app/{assets,rooms,livestreams,signage,attendance}/**"
  - "apps/web/src/app/api/{assets,locations,livestreams,signage,attendance}/**"
  - "apps/web/src/components/assets*"
  - "apps/web/src/lib/{qr,signage}*"
  - "packages/shared/src/signage/**"
  - "packages/shared/src/schemas/{asset,location,livestream,attendance}.ts"
  - "apps/api/src/db/schema/{assets,livestreams,signage,attendance,propresenter}.ts"
  - "apps/api/test/{assets,livestreams,signage,attendance}*"
  - "apps/api/test/fixtures/livestreams/**"
  - "apps/api/livestream-tools.txt"
  - "tests/signage/**"
  - "tests/smoke/{assets,livestreams,signage}.mjs"
  - "tests/e2e/tests/{assets,livestreams,signage,propresenter}*"
  - "apps/api/src/propresenter/**"
  - "apps/web/src/app/{propresenter,api/propresenter}/**"
  - "packages/shared/src/propresenter.ts"
  - "apps/api/test/propresenter*"
  - "apps/web/src/components/guide.tsx"
---

# Rooms and equipment, livestreams, signage, ProPresenter

Binding rules for this area, as binding as [CLAUDE.md](../../CLAUDE.md). Keep this current, and keep `paths` above covering the area's files.
A reference such as "see ## Search" means the section of that name in CLAUDE.md or in the rules file its index lists.

**Rooms and equipment** (`apps/api/src/assets/`, pages `/assets` ("Equipment" in the IT menu) and `/rooms`, migration 0082; design and
decisions in [docs/assets.md](../../docs/assets.md); rules and CSV parsing in `packages/shared/src/schemas/{asset,location}.ts`, unit-tested in
`apps/api/test/assets.test.ts`). Module `assets`: user tier = `assets:read:any` + `assets:checkout:own` (every volunteer sees the
inventory and checks out to and back from THEMSELVES), moderator = `assets:write:any` (add/edit, check out to anyone or a typed name,
see cost, purchase date and history), admin = `assets:admin` + `locations:admin` (delete, import, edit rooms). Reading rooms needs only a
session. Rules: (1) **one open check-out per item is the database's rule** (partial unique index `asset_checkouts_open_idx`); a 23505
is the "just checked out to ..." 409, returning is a conditional UPDATE. (2) Cost and purchase date are null in every answer to a
non-staff reader (`toDto`), never only hidden in the UI; search never indexes them. (3) A room is `location_id` (ON DELETE SET NULL)
on tickets, assets, racks, monitors, infra hosts and printers, checked by `checkLocation`/`LocationsService.check`; **a Cisco switch's
`location` is its snmp-server location, not a room**. Cabinets keep `racks.location` equal to the room name for older nodes, and the
`locations-adopt` job turns leftover text into rooms (CockroachDB cannot write a column added in the same migration transaction, so
the conversion is not in the migration). (4) Overdue reminders: job `asset-overdue` (hourly), CLAIM `reminded_for` = the due date
before sending (kind `asset.overdue`), 30+ days overdue when first seen = flagged silently. (5) Import is parsed and checked in the
browser (`parseAssetCsv`), sent as JSON (2000 rows, under the 1 MiB body limit), applied in one transaction. (6) Labels and room signs
are print pages whose QR SVG is made on the server from the request's own address (`lib/qr.ts`). (7) Search kind `asset`
(`ASSET_KINDS`, `canSeeAssets`); writes call `SearchService.assetsChanged()`. (8) Retention: returned check-outs after 3 years. MCP has
read and create/update tools (`catalog/assets.tools.ts`); check-out, return, due date, import and deletes are excluded. Tests: smoke
`tests/smoke/assets.mjs` (a throwaway volunteer account proves the own-only rules), e2e `assets.spec.ts`.

**Livestreams** (`apps/api/src/livestreams/`, page `/livestreams` in the Church Apps menu, migration 0084; design, platforms and what was not
verified in [docs/livestreams.md](../../docs/livestreams.md); rules in `packages/shared/src/schemas/livestream.ts`, unit-tested in
`apps/api/test/livestreams.test.ts` against REAL ffmpeg output in `test/fixtures/livestreams/`). Module `livestreams` (user reads, moderator
adds/edits/checks now, admin deletes and owns the `livestreams` settings: optional YouTube/Twitch/Facebook/Resi keys). **A stream has 1-8 destinations (migration 0106, 2026-12-06):** `livestreams` holds what is shared (schedule, intervals, alert group),
`livestream_destinations` holds the platform, the private link and every reading; **the checker, claims, confirmation, alert marker
and pictures are all per destination**, the stream's own state is `summariseDestinations`. The old platform and reading columns on
`livestreams` are not written any more (the `livestream-adopt` job converts a stream that has no destination, with the stream's id; a
history row with a null `destination_id` belongs to that one). Rules: (1) **it runs in
the API** (`livestream-checks` job, 10 s ticks; the worker cannot decrypt a private link or notify): a destination is CLAIMED with `claimed_until`
before it is read; status on its own clock (yt-dlp `-J` on a page, or a GET of an HLS/DASH link), and while live a sample (ffmpeg:
freeze/black/loudness/silence/per-channel level plus one JPEG still) on another. (2) **A problem is confirmed by two samples in a row**
(the second 30 s after the first), "not live" only inside a schedule window past its grace minutes, "cannot be read" after three
failures (`confirmedProblems`); outside its hours nothing is read and an open alert closes silently. (3) Alerts (`livestream.problem`,
urgent, an outage kind) go to the stream's group, else Monitoring's recipients, CLAIMED through `alerted_problem` (`alertMarker`).
(4) **yt-dlp and ffmpeg run with an argument array, an empty environment, a time limit and an output cap**; ffmpeg only on network
protocols; addresses go through `streamUrlProblem` + `assertFetchableHost` (no loopback, link-local, one-word container names; LAN allowed for
encoders), and **both programs connect only through the guarded proxy** (`net/guarded-proxy.ts`: yt-dlp `--proxy`, ffmpeg `-http_proxy`
plus `httpproxy` in its whitelist), which judges every redirect, segment and DNS answer; no proxy, no reading. yt-dlp is pinned by hash in `apps/api/livestream-tools.txt` (venv `/opt/ytdlp`); YouTube
breaks old versions, so update the pin when pages stop reading. (5) The private link is `stream_url_enc` (encrypted, never returned,
`[saved]` keeps it). (6) Nothing is ever sent that starts, stops or changes a stream (Resi's Go Live routes are never called).
Tests: `livestreams.integration.test.ts` (CockroachDB and YugabyteDB), smoke `tests/smoke/livestreams.mjs` (never reads a stream), e2e
`livestreams.spec.ts`.

**Signage** (`apps/api/src/signage/`, the Pi agent in `services/signage-agent/`, pages under `/signage` in the Church Apps menu, migrations
0091 and 0092; design, decisions and the hardware checks still to run in [docs/signage.md](../../docs/signage.md) section 0; rules in
`packages/shared/src/signage/`, unit-tested in `apps/api/test/signage-*.test.ts`). **Built 2026-11-08 against simulated Pis only: nothing has
run on a real Pi or TV yet.** The module has an in-app **Guide** tab (`/signage/guide`, built from `components/guide.tsx`; settings tables come from the catalog; admin-only parts hidden from others): when Signage behavior changes, update the guide as well as docs/signage.md. Other modules get a Guide tab the same way. Module `signage` (user reads, and edits the areas its group was given; moderator edits content, admin owns devices, discovery, settings, key and releases);
a non-system `signage` group holds moderator. Rules: (1) **Pis run stock Raspberry Pi OS Lite (or the full desktop image, which setup switches to console boot) and never contact the dashboard**: it finds them
(`signage-discover`: private subnets, /22 at most, knocks on port 22, never signs in; **only a host that looks like a Pi** (Pi MAC, a matching name, our setup banner: `isLikelyPi`) is listed, counted, marked New and announced, other SSH hosts wait in a collapsed "Other SSH hosts" section, and known equipment (IPAM gateways, Cisco switches, UniFi devices, monitored hosts) is skipped unless its address was typed in by hand), sets them up ("Adopt" in the UI since 2026-11-11; the code, routes and data still say `setup`) over SSH with the saved setup login once,
then manages them with its own Ed25519 key, DERIVED from `AUTH_SECRET` per generation (`ssh-key.ts`; the derivation strings never change;
"Make a new key" moves to the next generation). Host keys are pinned (`host_key` problem + "Trust the new host key"). Every command is
`signage-ctl <cmd>` with one JSON answer; with "restrict key" on, that is all the key may run. (2) **Settings live in the module**
(`/signage/settings`, `/signage/security`, category `signage`, `SIGNAGE_SECURITY_KEYS`/`SIGNAGE_GENERAL_KEYS`), never under Admin > Settings; the
pages mask secrets before they reach the browser. (3) **Applying settings can never lock the dashboard out**: the Pi starts a 120 s undo
(`revert-after`) and keeps the change only after a SECOND key login confirms it. (4) The manifest is compiled on the server (`compileManifest`,
14 days, schedule entries by priority 1-5 > fallback > logo slide; **one-time and weekly/monthly entries are one Schedule since 2026-11-11, and saving refuses two entries that would meet on a screen at the same priority** (`signageScheduleConflicts`; old events and rows are converted by the `signage-schedule-adopt` job, migration 0093)) and the Pi plays it on its own, power times included, while the
dashboard or Wi-Fi is down (an entry's `offAtEnd` switches the TV off at its end only when no other entry is on for that screen; CEC power asks the TV afterwards and falls back to the discrete power key, never a toggle; docs/signage.md section 9); a new version is stored only when the content differs, five kept, and `manifest_dirty_at` is cleared only if unchanged.
(5) Work is CLAIMED (`claimed_until`): setup runs (`signage-setup`), media conversion (`signage-media`, ffmpeg), sync; jobs `signage-compile`,
`signage-sync`, `signage-poll`, `signage-watch` (offline = `signage.device_offline`, an urgent outage kind), `signage-prune`, `signage-media-check`.
(6) Passwords typed for a Pi (login, sudo) are used for that run only, encrypted while it waits, redacted from the audit log and scrubbed from run
output. (7) Routes that reach a Pi or a TV are `@OperationalOnly`; MCP has content tools only. Search kinds `signage_screen`,
`signage_playlist`, `signage_media` (`SIGNAGE_KINDS`, gated on `signage:read:any`; one-off event playlists and devices are never indexed,
nor any address); writes call `SignageService.searchChanged()`. The home page's Systems and Meters show a `screens` area (`AREA_KEYS`)
only for a Signage reader on an install with a Pi set up (`readSignageHealth`: "offline" is the `signage-watch` job's `offline_alerted`,
so a TV off by its power times is not a problem; problems link to the screen's page, never the admin-only device page). (8) Media files go into a backup only when it asks
(`include_signage_media`; `SIGNAGE_FILE_PREFIXES`), are never removed by a restore, and a restored row whose file is absent becomes `missing`.
**Media folders** (docs/signage.md "Media folders"): a playlist item names a file OR a folder; anything that reads `signage_playlist_items` must handle a null `media_id` and go through `expandSignagePlaylistItems`, and anything that changes what a folder holds calls `markDirty`. Files played through a folder are not protected from deletion. (9) The agent ships in the api image (`/app/signage-agent`, bundle hash-checked); uploaded releases are checked before they are kept. An upload marked current counts only while it is NEWER than the bundled agent (`currentUpload`), and "update available" and the copy both use `currentAgentVersion`/`current()`, never `bundledAgent()` alone. The player records a file or overlay as shown only when mpv answered success. (10) **Forget resets the Pi** (agent 1.1.0, `release.py`, `SignageSetup.forget`): `DELETE /signage/devices/:id` pushes the agent, runs `signage-ctl release` (unlocks the first user, removes the key, SSH rules, firewall, accounts, agent and media, restores console/desktop boot; Wi-Fi untouched; read-only root lifted first, work resumes after the reboot) and refuses to forget a Pi it cannot reach unless `?reset=0`; **the row is not deleted until the reset is seen to finish** (status `resetting`, a `forget` run that waits for the dashboard's key to be refused, `forgetVerdict`, agent 1.1.2 `release-status`; a stuck reset turns the device `failed` with `FORGET_FAILED_PREFIX`), and notes that must survive a restart under the read-only root are `write_json(..., durable=True)`; see docs/signage.md section 4. A repeat setup, and "Show a code" on a set-up Pi, first try the dashboard's key (`recognize`, `openWithKey`): the dedicated login may only run `signage-ctl`, so the code is the agent's own `identify`. **mpv drops an `osd-overlay` the moment the IPC connection that made it closes**, so the player keeps ONE connection open (`Mpv.raw`; a connection per command drew the identify code and the logo slide for no time at all, found 2026-11-10 by driving a real mpv under Xvfb and capturing the screen); keep `--osd-level=1` too (the effect of 0 on overlays was not isolated). `agent-put` with the read-only root on is persisted to the real root (`persist_agent`), or the old agent returns at the next restart.
(11) **Live feed** (migration 0097, docs/signage.md "Live feed switching"): a screen's live input, optionally following a ProPresenter
timer; the rules are the pure `liveStep` (only a CHANGE of the timer switches), the `signage-live` job decides and ONE claimed worker per
screen carries decisions out (`seq`/`applied_seq`); a TV in standby is never switched. The two switch routes are moderator tier
(volunteers), unlike the rest of TV control. A test never reaches a real TV or ProPresenter.
(12) **OS updates run only in their own unit** (`osupdate.launch`, agent 1.2.0), never in the agent's process or before `READY=1`; slow work (apt, nmcli, ping) goes on the `care` thread, not the playback loop; an unfinished `phase` must stay recoverable (docs/signage.md "OS updates, the network...").
Tests: `signage.integration.test.ts` (CockroachDB and YugabyteDB), `tests/signage/fake-pi.sh` (real setup, lock-down, sync and key rotation
against two Debian containers over SSH; run by hand, not in `make regression`), the agent's pytest suite (`services/signage-agent/tests`),
smoke `tests/smoke/signage.mjs` (never reaches a Pi), e2e `signage.spec.ts`.

## ProPresenter

- **There can be several computers** (table `propresenters`, migration 0119, [docs/propresenter.md](../../docs/propresenter.md)). `PropresenterService`
  holds the list, `ProPresenterMachine` talks to one. **Which one is never guessed**: a route takes `@Which()` (`?propresenter=<id>`) and goes
  through `pick`/`require`, which refuse when several are set up and none is named; the web always names it (`ppUrl`). A new feature that
  uses ProPresenter stores the computer's id beside whatever it points at, and does not let one that is off delay another
  (`SignageLive.look`). The `propresenter.*` settings are only read by the `propresenter-adopt` job. Everyone with access uses all of
  them; finer permissions are undecided (`TODO.md`).
- **The commands are GETs** in ProPresenter's API (openapi.propresenter.com): trigger next/previous/cue and clear layer change the
  screens. There is no "clear all" layer; `clearAll` clears each of `PROPRESENTER_LAYERS`.
- **Cue numbers follow the arrangement being played**, which repeats and reorders groups and is not always the presentation's
  `current_arrangement` (a playlist item has its own; a current one can be listed with no groups). `propresenterDeck` picks the
  candidate matching the count in `/v1/presentation/slide_index` (`total_cues` of `/v1/presentation/active` is not it).
  **Thumbnails are numbered by the presentation's arrangement**, not the playlist's: use `cue.thumbnail`. The page switches
  clicking off when its grid and ProPresenter's count differ, and `triggerCue` refuses unless presentation, slides and order
  are what the person clicked in.
- The slide page is view-only until "Unlock controls" is pressed, every visit. Triggering needs `propresenter:admin`,
  `@OperationalOnly`; no MCP tool shows a chosen slide.
- Never send a command to the configured ProPresenter from a test or a check: use the stand-in server
  (`propresenter-commands.test.ts`), and block POSTs when driving the real page in a browser.
- **No slide click while a playlist is playing** (21.4.2, checked 2026-11-30): the `active`, `focused` and `{uuid}` cue triggers all
  switch ProPresenter to the library copy (`/v1/playlist/active` turns null, its highlight border goes, the playlist's arrangement is
  lost, so Next skips repeats). The API has no cue trigger inside a playlist item, and the legacy `/remote` socket answers "Remote
  not enabled" even with Remote on. `triggerCue` refuses when a playlist is active or cannot be asked; next and previous keep it.

- **Playlist view** (2026-12-07, read only): `/propresenter` has a second view listing a playlist's items in order, each presentation openable to its slides in the arrangement THAT ITEM plays (`propresenterItemDeck`, built on `propresenterDeck`; thumbnails keep the presentation's own numbers). Routes `GET /propresenter/playlists`, `playlists/active`, `playlists/:uuid`, `playlists/:uuid/items/:index/deck`; the parsers (`propresenterPlaylists`, `propresenterPlaylist`, `propresenterActivePlaylist`) follow the published API and are tolerant, never captured from a real ProPresenter. Slides stay unclickable there; no command was added (jumping to an item waits for the operator-watched trigger test in `TODO.md`).

## Attendance

Design and limits: [docs/attendance.md](../../docs/attendance.md). Rules that are not obvious from the code:

- **Tiers:** user reads finished events and the dashboard; moderator enters numbers (`attendance:write:any`); admin does the rest. A viewer
  never gets an event that is on now (`phase === "now"`) unless `attendance.live_counts_for_viewers` is on: the controller redacts
  it (`hideLiveEvent`, `hideLiveDetail`) and the dashboard drops it (`hideLive`). A new route that returns counts must do the same.
- **The figure** is the manual total (latest number per count box, summed), else the camera peak. `attendance_events.camera_peak` is kept
  on the event so camera readings can be pruned (400 days) without changing history.
- **Series** events are made 28 days ahead by `attendance-series-expand`; the unique partial index on (series_id, starts_at) makes it
  idempotent. Times go through `zonedTimeToUtc` so a change of clocks does not move a service.
- **Cameras** are read only while an event that counts by camera is on in the camera's room. The address is stored encrypted
  (`source_url_enc`), answered as `[saved]`, and judged by `assertFetchableHost` when read, not only when typed. Reading is
  `@OperationalOnly()`. A frame goes to the `vision` service (`VISION_URL`, default `http://vision:8080`; always running, no flag); no feature
  talks to a detector any other way. Only detections with feet inside the optional zone and score at or above the camera's confidence count.
- **Plan pictures** are attachments of parent type `attendance_plan`. Deleting a room leaves its picture behind (known gap).
- **Fisheye cameras** (`attendance_cameras.fisheye`, `services/vision/fisheye.py`, page `/attendance/plans/<room>/background`): flattening and blending run only in the vision service (`POST /compose`); the API sends the stored pictures and the lens numbers typed on the screen. Snapshot (`POST cameras/:id/snapshot`) reaches the camera so is `@OperationalOnly`; the picture upload takes a JPEG only. Checked against simulated pictures only. Tests: `services/vision/tests/test_fisheye.py`, e2e `attendance-fisheye.spec.ts`.
- **Fisheye counting, seats, lining up, room outline** (docs/attendance.md, "Counting from fisheye cameras, seats, lining up, room outline"): a fisheye camera is read through `POST /fisheye/read` (virtual side-on views, positions in plan feet), never through `/detect`; each camera counts only the people it is nearest to straight down over (`ownerOf`/`countFloorPeople` in the shared package), so overlapping cameras never double count. The seat view (`GET rooms/:id/seats`, MCP `attendance_seats`) is live numbers and follows the live-counts rule (403 for a viewer when it is off); it shows colors only, never a camera picture. A seat is judged only within 45 degrees of straight down; unknown is never shown as free. `POST plans/:id/background/align` only suggests settings (the page applies and can undo). `attendance_plans.outline` is optional: a save that leaves it out keeps it, null clears it. The thresholds are guesses tuned on simulation.
- Tests: `apps/api/test/attendance.test.ts`, `apps/api/test/attendance-seats.test.ts`, `tests/smoke/attendance.mjs`, `tests/e2e/tests/attendance.spec.ts`, `tests/e2e/tests/attendance-fisheye.spec.ts`, `tests/e2e/tests/attendance-seats.spec.ts`, `services/vision/tests`.

**Signage checks, sound, resolution, floor plan (2026-12-07).** Details in `docs/signage.md`. Rules: a screen is judged only while it should be showing something, after the grace period, never while offline or in maintenance mode, and a screen-check alert goes out once per change (`signage_devices.check_alerted`, kind `signage.screen_check`, urgent). The `signage-thumbs` job takes at most 6 screenshots a tick. The apply config carries `displayMode` only when not the default, so existing settings hashes hold. The manifest carries `snd`/`audio` only when used. Floor plan pictures are attachments of parent type `signage_floor`; its three tables are backed up as data. Change any of them: update the in-app Guide as well.

**Screens page TV state (2026-12-17).** The OFF frame comes from `screenTvView` (the Pi's own reading of the TV, then the schedule), never from `powerNow` alone; a TV that answers nothing while off is marked per screen (`tv_silent_when_off`). Change it: update the Guide as well.

**Power times** are the setting `signage.power_times` (default off; migration 0116 turns it on where times exist). Code that needs power times asks `SignageService.powerTimesOn()`; the compiler passes none when off. **The agent never repeats a switch the TV has confirmed** (`drive_tv`, 1.2.10): do not add a re-send after a reading shows the wanted state.

**Schedule items** (`signage_schedule_items`, migration 0117): an entry's what-plays-where is its items, not its own `target_*`/`playlist_id` columns, which only mirror the first item for the previous release. Read through `scheduleItemsOfRow` / `compileSchedules`; write through `writeScheduleItems`; code that removes a screen or group goes through `removeTargetFromSchedules`. A new reader of schedules must handle several items per entry.

**Areas** (`signage_access`, migration 0118; docs/signage.md "Editing only some screens"): a viewer's group may change chosen screens and folders. A route behind `SIGNAGE_WRITE_AREA` must ask `SignageAccess` about the row as it is AND as it would become before writing; a new write route that has no such check keeps `SIGNAGE_WRITE_ANY`. Pages decide buttons with `perms.scope` and the `mayChange...` functions, not `perms.write`. Deleting something an area can name calls `removeAreas`. Playlist folders share `SignageFolderService` with the media folders (`kind`).
