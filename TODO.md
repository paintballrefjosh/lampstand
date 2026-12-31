# To do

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
- [ ] The red screen check on a real TV: turn one off with its remote while something is scheduled (thumbnails confirmed on real screens 2026-12-25)

## mdadm detail and ProPresenter playlists: left to try

Built 2026-12-07. mdadm: built-in `mdadm-detail` (see `docs/service-monitoring.md`, "mdadm detail"). ProPresenter: the "Playlist" view on `/propresenter` (read only).

- [ ] mdadm: run `mdadm-detail` on the real server with passwordless sudo, and check the member and serial columns against `mdadm --detail`
- [ ] mdadm: a degraded and a rebuilding array on a throwaway array (only a made-up output was tested), never the real server
- [ ] SMART: the template is built (`smart`, 2026-12-22, made-up outputs only): run it on the real server and compare with `smartctl -a`, including a sleeping disk
- [x] ProPresenter: open the Playlist view against the real ProPresenter (the parsers follow the published API, not a capture): playlist tree, items, the arrangement per item
- [x] ProPresenter: thumbnails of an item that is not active use the presentation's own picture numbers; check they match what the item plays
- [x] ProPresenter, with someone watching: does triggering a playlist item (`/v1/playlist/{playlist}/{index}/trigger`) keep ProPresenter in the playlist? If so, offer jumping to the start of an item. Commands there are GETs: never try one without the operator's go-ahead (21.4.2)
- [x] ProPresenter: decide whether access should be finer than all or nothing. Since 2026-12-24 there can be several computers, and everyone with ProPresenter access can use all of them (`docs/propresenter.md`). The model to copy would be Signage areas (`signage_access`, "Editing only some screens" in `docs/signage.md`): a group limited to chosen computers. Decided 2026-12-30: no finer control for now.
- [x] ProPresenter: try two real computers at once: switching between them on the page, and screens that follow timers on different ones
- [x] ProPresenter: decide about remote extras: clear single layers, timers, macros, looks, stage messages

## Upgrades from the web interface: left to try

Built 2026-12-17 (`docs/upgrade-gui.md`, all four phases): Admin > Updates upgrades a server or a cluster. Tried on one machine only, also with the checkout on NFS and under Fedora (2026-12-24).

- [x] A cluster whose nodes are separate machines (works, 2026-12-30)
- [ ] The runner pulling published images (`IMAGE_REGISTRY`) instead of building
