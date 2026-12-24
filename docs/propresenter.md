# ProPresenter: several computers

Built 2026-12-24. A church can run ProPresenter 7 in more than one room; until then the dashboard knew one computer, kept in the
`propresenter.host/port/password` settings.

## What there is

- **The list** is the table `propresenters` (migration 0119): name (unique), host, port, encrypted password, and an optional room. It is
  edited at `/propresenter/settings` by ProPresenter admins (at most 20). The answer to anyone else leaves the addresses out.
- **The page** `/propresenter` shows a button for each computer when there are several; `?machine=<id>` in the address opens one, so a
  room's page can be bookmarked. Choosing another starts afresh with the controls locked, and the lock button says which computer it
  controls.
- **Signage**: a screen's live feed timer is a timer on one computer (`signage_screens.live_propresenter_id`). See "Live feed
  switching" in [signage.md](signage.md).
- **Menu alerts**: one for each computer that does not answer.

## Rules

- **Which computer is never guessed.** Every route takes `?propresenter=<id>`; leaving it out works only while exactly one is set up
  (so older API clients go on working), otherwise it is a 400 and nothing is sent. An id that is gone is a 404, never "the one that is
  left". The answer to a command carries the computer's id and name, which is how the audit log says who was told.
- **A stored password is never sent to an address it was not typed for**: changing the host or port asks for it again, and so does
  testing another address.
- **A computer is not removed while a screen follows one of its timers**; the message names the screens.
- **One that is off must not slow the others.** The `signage-live` watcher asks each computer separately (`SignageLive.look`): it waits
  1.5 s for one that answered last time and 0.25 s for one that did not, goes on without it (which switches nothing), and uses a late
  answer at its next look.

## The one from before

The `propresenter-adopt` job (every minute, and before the first one is added by hand) makes a row called "ProPresenter" from the old
settings while the table is empty, always with the same id, and links the screens that follow a timer to it. The settings are left as
they are for the previous release during an upgrade, and for a backup made before this. Removing the last computer empties
`propresenter.host`, or the job would bring it back. An edit made on a node that still runs the previous release after that is not
copied.

## Not decided

**Permissions for each computer.** Everyone with ProPresenter access sees every computer, and every ProPresenter admin controls all of
them (decided 2026-12-24, to keep it simple). Whether a group should be limited to chosen computers, the way Signage areas limit a
group to chosen screens, is open: see `TODO.md`.

## Tests

`propresenter.integration.test.ts` and `signage-live.integration.test.ts` (CockroachDB and YugabyteDB, stand-in computers),
`propresenter-commands.test.ts`, smoke `run.mjs`, e2e `propresenter.spec.ts`. Not tried with two real ProPresenters.
