# Attendance

Counts how many people came to each event, by hand or from camera video. Branch `attendance`; raises the app version to v2.0 when merged.

## What it does

- **Events** have a room (from the Rooms module), a start, a length and a title. A **weekly series** makes its events four weeks ahead
  (`attendance-series-expand`, every 30 minutes, idempotent), so counters pick an instance.
- **Floor plan** per room: an optional picture plus drawn objects (rectangle, oval, line, polyline, stage, tech booth, table, chair,
  row of chairs, person, text), the same set as Beacon's room plans. Admins also drag **count boxes** onto it; a counter types a
  number into each box (a section), and the event's figure is the sum of the latest number per box.
  A new room starts at 200 x 150 ft with a 1 ft snap. The room is a rectangle and nothing may sit outside its walls: the editor slides
  an object back in as it is moved, turned or resized, and when the room is made smaller. A room that is not a rectangle is drawn as the
  rectangle that encloses it, with walls (lines) and an unusable area (a filled rectangle or polyline) drawn inside it.
- **Cameras** (admin): an RTSP address (recommended: nearly every IP camera has one), a still-image URL, or a UniFi Protect camera when
  UniFi is set up. A zone polygon drawn on the last picture limits what counts. While an event that counts by camera is on, each
  camera is read every few seconds; the highest total is the event's camera peak.
- **Dashboard**: timeline of the figure per event, with period, room and series filters, and a table alternative.

## Who can do what

| Tier | Can |
|---|---|
| user | read the dashboard and finished events; live numbers only if Attendance Settings turns on live counts for viewers |
| moderator | everything above plus live numbers, entering counts, listing cameras |
| admin | events, series, plans, cameras, closing and reopening events, settings |

## Camera counting

`services/vision` is a small Python service (YOLOX-s on ONNX Runtime, CPU, Apache-2.0 model with a pinned checksum). It is a normal compose service (no flag, no profile): idle until an event counts by camera; the API reaches it at `VISION_URL`, default `http://vision:8080`. The API grabs one frame (ffmpeg for
RTSP, an HTTP fetch for stills, the Protect snapshot for UniFi), posts it to the service and keeps people whose feet fall inside the zone.
Wide pictures are tiled. The picture and detections are shown on the Cameras page for tuning.

## Fisheye cameras and the room picture

Built for ceiling cameras that look straight down through a fisheye lens (planned: two or more per room, for example the Reolink FE-P).
**The room picture page** (`/attendance/plans/<room>/background`, linked from the plan editor's Picture box, admins only) flattens each
camera's latest picture onto the plan and blends them; the result becomes the room's background, exactly as an uploaded picture would.

- **Geometry** (`services/vision/fisheye.py`): a floor point at ground distance `d` from the spot under a camera `h` feet up is `atan(d / h)`
  off the optical axis, and the lens model (equidistant, equisolid or stereographic) puts it at a radius in the round picture. So each
  pixel of the plan is traced back into the camera picture; no corner clicking. The admin gives each camera its place on the plan (drag
  the marker), height, which way its picture is turned, the lens type and field of view, and where the circle sits in the frame (a blue circle
  on the camera's picture shows it; a yellow ring shows how far out is used, default 65 degrees from straight down).
- **Blending:** each camera counts most where it looks straight down (`(1 - angle / limit) ** 2`), so the nearest camera wins and the seam is a
  fade. Things above the floor (heads, chair backs) lean differently in two cameras, so the pictures are not averaged.
- **Preview** is live (drawn by `POST /compose` on the vision service from the stored pictures and the numbers on the screen; nothing is saved).
  "Use this as the room picture" saves the lens setups (`attendance_cameras.fisheye`), draws a JPEG about 2000 px wide and stores it as the plan picture.
- **Pictures:** "Take a picture now" (`POST cameras/:id/snapshot`, reaches the camera, session only, no counting) or "Use a saved picture" (a JPEG
  from the camera's own app, `POST cameras/:id/picture`), for a camera the dashboard cannot reach yet. Take them while the room is empty.
- **Tests:** `services/vision/tests/test_fisheye.py` draws a known floor through a simulated camera (`fisheye.simulate`) and checks that flattening
  gives the floor back, for each lens, a turned and a mirrored camera, a wrong lens or turn being clearly worse, and two cameras blended;
  e2e `attendance-fisheye.spec.ts` uses simulated pictures (`tests/e2e/fixtures`, made by `services/vision/tests/make_sample.py`).

## Counting from fisheye cameras, seats, lining up, room outline

- **Counting** (`services/vision/fisheye_count.py`, `POST /fisheye/read`). The bundled detector was trained on side-on pictures, so a fisheye picture
  is never given to it as it is. About 15 virtual pinhole cameras at the lens (one straight down, rings at half and nine-tenths of the usable angle),
  each turned so up is up in the room, are cut out of the picture and run through the detector. A person's box middle, seen from the lens, is a ray;
  it meets the plane `PERSON_CENTER_FT` (2.4 ft) above the floor at a spot in plan feet. Duplicates from overlapping views (1.3 ft) are merged. A
  reading takes about 6 s on the CPU. Height of the person's middle is the one thing one camera cannot know: standing people read about 1 ft farther
  out than they are, seated ones within about 0.5 ft, so the position is trusted for dedupe and for seats within 45 degrees of straight down, not beyond.
- **Several cameras, one person:** each camera counts only the people it is nearest to straight down over (`ownerOf`, `countFloorPeople` in the shared
  package; ties to the lower id), and only cameras that read lately count as "there" (`fisheyeFresh`: four intervals, at least two minutes). So the
  existing sum of per-camera readings (`cameraPeak`) stays right without the cameras agreeing in time. A fisheye camera's zone is not used: the room's
  floor is (the rectangle, or the outline). Its last reading is kept on the camera (`people`, `seat_change`; volatile in the backup registry).
- **Seat view** (`/attendance/seats`, `GET /attendance/rooms/:locationId/seats`, MCP `attendance_seats`). Seats are the plan's chairs and the chairs of
  each row (`planSeats`; ids `<row id>#<n>`). `seatStates` merges the fresh cameras' people, judges each seat by the camera that sees it nearest to
  straight down (within 45 degrees, `SEAT_MAX_ANGLE_DEG`), gives each person the nearest seat within 1.2 ft, and calls a seat with nobody on it but
  a changed floor (against the **empty-room picture**, kept per camera with "Keep this picture as the empty room") **unknown**, not free. Unknown is
  also what a seat nobody reads is. Live numbers: the same rule as an event in progress (counters and admins; viewers only when live counts for viewers
  is on, else 403). The page shows colors and shapes only, no camera picture, polls every 7 s, and says when the cameras last read. Cameras only read
  while an event that uses cameras is on in the room. The empty-room picture lives in `attendance_camera_pictures` (a runtime table), so it is taken again after a restore.
- **Lining up** (`services/vision/fisheye_align.py`, `POST /align`, `POST plans/:id/background/align`). The first camera is held; each next one is moved
  (x, y, turn, height) to maximize the normalized correlation of its flattened picture with the cameras already placed, coarse grid then fine search.
  The page fills the suggested settings in for review and can undo; nothing is saved until "Use this as the room picture". It needs a floor with
  something to see and an overlap of at least 400 pixels at 3 px/ft.
- **Room outline** (`attendance_plans.outline`, the plan editor's "Room shape"). A room that is not a rectangle gets its walls drawn; objects and count
  boxes slide back inside them (`keepInsideOutline`), people outside are not counted, and an older page that leaves the outline out keeps the saved one.
- **Tests:** `services/vision/tests/test_fisheye_count.py` draws people as cylinders through the simulated lens (`fisheye.simulate(..., people)`) and uses a
  stand-in detector, so the geometry is tested, not the network; `apps/api/test/attendance-seats.test.ts`; `plan-math.test.ts`; smoke; e2e `attendance-seats.spec.ts`.

## Not verified yet

- **Fisheye geometry has only been checked against simulated pictures**, drawn with the same lens formulas the flattening inverts. Whether a real
  FE-P's RTSP stream is the raw circle (not dewarped in the camera), which lens curve it follows and how much of the frame the circle fills are unknown.

- **The detector has not seen a real fisheye picture.** Counting, seat matching and the thresholds (`SEAT_CHANGED`, 45 degrees, 1.2 ft, the 2.4 ft person height)
  were tuned on simulation only; expect to adjust them on footage from a real camera. Lining up has only met simulated floors.
- The UniFi Protect snapshot route (`/proxy/protect/integration/v1/cameras/{id}/snapshot`) has not been tried against a real Protect.
- Tiling on a large real room and RTSP against a real camera have not been tried.
- `scripts/upgrade.sh`, `release.sh` and `tests/cluster/sim.sh` have not been checked for the new `vision` image (they build or pull every service, so they should pick it up).

## Known limits

- A moderator cannot create events, only enter numbers.
- A deleted room leaves its plan picture behind.
- Event times in the form follow the browser clock; series times follow the site clock.
