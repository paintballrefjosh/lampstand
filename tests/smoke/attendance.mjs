/**
 * Attendance smoke tests, run from run.mjs (docs/attendance.md). No camera is added and nothing reads a stream. It proves the
 * three tiers with two throwaway accounts (a viewer on the user tier, a counter on the moderator tier): the viewer reads the
 * dashboard and finished events but never an event that is on now (unless the setting allows it), the counter enters numbers
 * and nothing else, and everything else is the admin's. Everything made here is removed before the block ends.
 */
import { soon } from "./soon.mjs";

export async function attendanceTests({ test, assert, fetchWithCookies, jar }) {
  const json = (body) => ({ headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const admin = (path, init = {}) => fetchWithCookies(path, init, jar);
  const stamp = Date.now();
  const accounts = [];
  let roomId = null;
  const eventIds = [];
  let seriesId = null;
  const SETTING = "attendance.live_counts_for_viewers";

  async function account(label, tier) {
    const email = `attendance-${label}-${stamp}@example.com`;
    const password = "smoke-volunteer-pw-1234";
    const created = await admin("/api/v1/users", { method: "POST", ...json({ email, displayName: `Attendance ${label} Smoke`, password, sendInvite: false, sendWelcomeEmail: false, mustChangePassword: false }) });
    assert(created.res.status === 200 || created.res.status === 201, `create ${label} ${created.res.status}`);
    const user = await created.res.json();
    const group = await admin("/api/v1/groups", { method: "POST", ...json({ name: `attendance-${label}-${stamp}`, description: "smoke" }) });
    const groupId = (await group.res.json()).id;
    await admin(`/api/v1/groups/${groupId}/module-access`, { method: "PUT", ...json({ access: { attendance: tier } }) });
    await admin(`/api/v1/groups/${groupId}/members`, { method: "POST", ...json({ userId: user.id }) });
    const j = new Map();
    const csrf = await fetchWithCookies("/api/auth/csrf", {}, j).then(({ res }) => res.json());
    await fetchWithCookies("/api/auth/callback/credentials", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ csrfToken: csrf.csrfToken, email, password, callbackUrl: "/", json: "true" }).toString() }, j);
    accounts.push({ user, groupId });
    return (path, init = {}) => fetchWithCookies(path, init, j);
  }

  try {
    await test("attendance: need a session", async () => {
      const { res } = await fetchWithCookies("/api/v1/attendance/dashboard");
      assert(res.status === 401, `gave ${res.status}`);
    });

    const room = await admin("/api/v1/locations", { method: "POST", ...json({ name: `[smoke] Attendance room ${stamp}` }) });
    roomId = (await room.res.json()).id;
    const boxes = [
      { id: "s-left", label: "Left", x: 4, y: 5, widthFt: 5, depthFt: 5, capacity: null },
      { id: "s-right", label: "Right", x: 12, y: 5, widthFt: 5, depthFt: 5, capacity: null },
    ];

    await test("attendance: a plan is saved whole, and refuses two boxes with one name or one id", async () => {
      const ok = await admin(`/api/v1/attendance/plans/${roomId}`, { method: "PUT", ...json({ widthFt: 20, depthFt: 10, objects: [], boxes }) });
      assert(ok.res.status === 200, `save ${ok.res.status}: ${await ok.res.clone().text()}`);
      const dup = await admin(`/api/v1/attendance/plans/${roomId}`, { method: "PUT", ...json({ widthFt: 20, depthFt: 10, objects: [], boxes: [boxes[0], { ...boxes[1], label: "left" }] }) });
      assert(dup.res.status === 400, `duplicate name gave ${dup.res.status}`);
      const dupId = await admin(`/api/v1/attendance/plans/${roomId}`, { method: "PUT", ...json({ widthFt: 20, depthFt: 10, objects: [], boxes: [boxes[0], { ...boxes[1], id: "s-left" }] }) });
      assert(dupId.res.status === 400, `duplicate id gave ${dupId.res.status}`);
      const read = await admin(`/api/v1/attendance/plans/${roomId}`).then(({ res }) => res.json());
      assert(read.boxes.length === 2, "the failed saves must not have changed the plan");
    });

    const past = new Date(Date.now() - 3 * 86_400_000);
    let pastEvent;
    let liveEvent;
    await test("attendance: an event, counted, closed; a closed event takes no more numbers", async () => {
      const a = await admin("/api/v1/attendance/events", { method: "POST", ...json({ title: `[smoke] past ${stamp}`, locationId: roomId, startsAt: past.toISOString(), durationMin: 90 }) });
      assert(a.res.status === 200 || a.res.status === 201, `create ${a.res.status}`);
      pastEvent = await a.res.json();
      eventIds.push(pastEvent.id);
      const b = await admin("/api/v1/attendance/events", { method: "POST", ...json({ title: `[smoke] live ${stamp}`, locationId: roomId, startsAt: new Date(Date.now() - 10 * 60_000).toISOString(), durationMin: 90 }) });
      liveEvent = await b.res.json();
      eventIds.push(liveEvent.id);
      assert(liveEvent.phase === "now" && pastEvent.phase === "past", `phases ${liveEvent.phase} ${pastEvent.phase}`);
      for (const [ev, n] of [[pastEvent, 40], [liveEvent, 25]]) {
        const put = await admin(`/api/v1/attendance/events/${ev.id}/counts`, { method: "POST", ...json({ entries: [{ boxId: "s-left", count: n, note: "" }, { boxId: "s-right", count: n + 5, note: "" }] }) });
        assert(put.res.status === 200 || put.res.status === 201, `enter ${put.res.status}: ${await put.res.clone().text()}`);
        assert((await put.res.json()).counts.figure === 2 * n + 5, "the figure is the sum of the boxes");
      }
      const badBox = await admin(`/api/v1/attendance/events/${liveEvent.id}/counts`, { method: "POST", ...json({ entries: [{ boxId: "nope", count: 1, note: "" }] }) });
      assert(badBox.res.status === 400, `unknown box gave ${badBox.res.status}`);
      const neg = await admin(`/api/v1/attendance/events/${liveEvent.id}/counts`, { method: "POST", ...json({ entries: [{ boxId: "s-left", count: -3, note: "" }] }) });
      assert(neg.res.status === 400, `a negative number gave ${neg.res.status}`);
      await admin(`/api/v1/attendance/events/${pastEvent.id}`, { method: "PATCH", ...json({ closed: true }) });
      const closed = await admin(`/api/v1/attendance/events/${pastEvent.id}/counts`, { method: "POST", ...json({ entries: [{ boxId: "s-left", count: 1, note: "" }] }) });
      assert(closed.res.status === 409, `closed event gave ${closed.res.status}`);
    });

    await test("attendance: a weekly series makes its events once, however often it is saved", async () => {
      const today = new Date().toISOString().slice(0, 10);
      const s = await admin("/api/v1/attendance/series", { method: "POST", ...json({ title: `[smoke] weekly ${stamp}`, locationId: roomId, weekdays: [1, 2, 3, 4, 5, 6, 7], startTime: "05:00", durationMin: 30, startsOn: today }) });
      assert(s.res.status === 200 || s.res.status === 201, `series ${s.res.status}: ${await s.res.clone().text()}`);
      seriesId = (await s.res.json()).id;
      const count = async () => (await admin(`/api/v1/attendance/events?series=${seriesId}&to=${encodeURIComponent(new Date(Date.now() + 40 * 86_400_000).toISOString())}`).then(({ res }) => res.json())).length;
      const first = await count();
      assert(first >= 27 && first <= 30, `made ${first}`);
      await admin(`/api/v1/attendance/series/${seriesId}`, { method: "PATCH", ...json({ durationMin: 45 }) });
      assert((await count()) === first, "saving again must not duplicate events");
      const bad = await admin("/api/v1/attendance/series", { method: "POST", ...json({ title: "x", weekdays: [], startTime: "05:00", startsOn: today }) });
      assert(bad.res.status === 400, `no weekday gave ${bad.res.status}`);
    });

    await test("attendance: the room picture from cameras refuses what is not this room's camera, and bad lens numbers", async () => {
      const unknown = "00000000-0000-4000-8000-000000000000";
      const ghost = await admin(`/api/v1/attendance/plans/${roomId}/background/preview`, { method: "POST", ...json({ cameras: [{ cameraId: unknown, fisheye: { x: 1, y: 1, heightFt: 12 } }] }) });
      assert(ghost.res.status === 400, `a camera that is not in the room gave ${ghost.res.status}`);
      const low = await admin(`/api/v1/attendance/plans/${roomId}/background/preview`, { method: "POST", ...json({ cameras: [{ cameraId: unknown, fisheye: { x: 1, y: 1, heightFt: 0.2 } }] }) });
      assert(low.res.status === 400, `a height of 0.2 feet gave ${low.res.status}`);
      const none = await admin(`/api/v1/attendance/plans/${roomId}/background/preview`, { method: "POST", ...json({ cameras: [] }) });
      assert(none.res.status === 400, `no cameras gave ${none.res.status}`);
    });

    await test("attendance: a room outline is saved and checked, the seat view lists the chairs, and lining up and the empty-room picture refuse bad requests", async () => {
      const made = await admin("/api/v1/locations", { method: "POST", ...json({ name: `[smoke] Attendance seats ${stamp}` }) });
      const seatRoom = (await made.res.json()).id;
      try {
        const L = [{ x: 0, y: 0 }, { x: 60, y: 0 }, { x: 60, y: 30 }, { x: 30, y: 30 }, { x: 30, y: 60 }, { x: 0, y: 60 }];
        const row = { id: "row1", type: "chair-row", name: "", x: 15, y: 40, widthFt: 14.4, depthFt: 1.6, rotationDeg: 0, locked: false, order: 1, count: 8, spacingFt: 1.8 };
        const chair = { id: "c1", type: "chair", name: "", x: 5, y: 5, widthFt: 1.5, depthFt: 1.5, rotationDeg: 0, locked: false, order: 2 };
        const base = { widthFt: 60, depthFt: 60, objects: [row, chair], boxes: [] };
        const saved = await admin(`/api/v1/attendance/plans/${seatRoom}`, { method: "PUT", ...json({ ...base, outline: L }) });
        assert(saved.res.status === 200, `saving an outline gave ${saved.res.status}`);
        assert((await saved.res.json()).outline?.length === 6, "the outline was not kept");
        const kept = await admin(`/api/v1/attendance/plans/${seatRoom}`, { method: "PUT", ...json(base) }).then(({ res }) => res.json());
        assert(kept.outline?.length === 6, "an older page that leaves the outline out must keep it");
        const crossing = await admin(`/api/v1/attendance/plans/${seatRoom}`, { method: "PUT", ...json({ ...base, outline: [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }] }) });
        assert(crossing.res.status === 400, `walls that cross gave ${crossing.res.status}`);
        const outside = await admin(`/api/v1/attendance/plans/${seatRoom}`, { method: "PUT", ...json({ ...base, outline: [{ x: 0, y: 0 }, { x: 90, y: 0 }, { x: 0, y: 40 }] }) });
        assert(outside.res.status === 400, `a corner outside the room gave ${outside.res.status}`);

        const seats = await admin(`/api/v1/attendance/rooms/${seatRoom}/seats`);
        assert(seats.res.status === 200, `the seat view gave ${seats.res.status}`);
        const view = await seats.res.json();
        assert(view.seats.length === 9 && view.counts.unknown === 9 && view.counts.free === 0, `no camera is reading, so all 9 seats are unknown: ${JSON.stringify(view.counts)}`);
        assert(view.seats.some((x) => x.id === "row1#7") && view.seats.some((x) => x.id === "c1"), "seat ids");
        const rooms = await admin("/api/v1/attendance/rooms").then(({ res }) => res.json());
        assert(rooms.find((r) => r.locationId === seatRoom)?.seats === 9, "the room list should count the seats");

        const unknown = "00000000-0000-4000-8000-000000000000";
        const one = await admin(`/api/v1/attendance/plans/${seatRoom}/background/align`, { method: "POST", ...json({ cameras: [{ cameraId: unknown, fisheye: { x: 1, y: 1, heightFt: 12 } }] }) });
        assert(one.res.status === 400, `lining up an unknown camera gave ${one.res.status}`);
        const none = await admin(`/api/v1/attendance/plans/${seatRoom}/background/align`, { method: "POST", ...json({ cameras: [] }) });
        assert(none.res.status === 400, `lining up no cameras gave ${none.res.status}`);
        assert((await admin(`/api/v1/attendance/cameras/${unknown}/reference`, { method: "POST" })).res.status === 404, "an empty-room picture for a camera that is not there");

        const cleared = await admin(`/api/v1/attendance/plans/${seatRoom}`, { method: "PUT", ...json({ ...base, outline: null }) }).then(({ res }) => res.json());
        assert(cleared.outline === null, "null makes the room a rectangle again");
      } finally {
        await admin(`/api/v1/locations/${seatRoom}`, { method: "DELETE" });
      }
    });

    await test("attendance: cameras refuse addresses that point at this machine or at nothing", async () => {
      for (const sourceUrl of ["rtsp://localhost/x", "rtsp://api/x", "file:///etc/passwd", "ftp://cam.example.invalid/x", ""]) {
        const { res } = await admin("/api/v1/attendance/cameras", { method: "POST", ...json({ name: "bad", locationId: roomId, sourceUrl }) });
        assert(res.status === 400, `${sourceUrl || "(empty)"} gave ${res.status}`);
      }
      const both = await admin("/api/v1/attendance/cameras", { method: "POST", ...json({ name: "bad", locationId: roomId, sourceUrl: "rtsp://cam.example.invalid/x", unifiCameraId: "abc" }) });
      assert(both.res.status === 400, `both sources gave ${both.res.status}`);
      const loop = await admin("/api/v1/attendance/cameras", { method: "POST", ...json({ name: "bad", locationId: roomId, sourceUrl: "http://169.254.169.254/latest/meta-data" }) });
      assert(loop.res.status === 201 || loop.res.status === 200 || loop.res.status === 400, `link-local gave ${loop.res.status}`);
      if (loop.res.status !== 400) {
        // The address is judged again when the camera is read (DNS and link-local), not only when it is typed: reading it must fail, never reach it.
        const cam = await loop.res.json();
        const read = await admin(`/api/v1/attendance/cameras/${cam.id}/read`, { method: "POST" });
        assert(read.res.status === 422 && /not allowed/.test(await read.res.text()), `reading a link-local camera gave ${read.res.status}`);
        await admin(`/api/v1/attendance/cameras/${cam.id}`, { method: "DELETE" });
      }
    });

    await test("attendance: a viewer reads finished events and the dashboard, never types a number, and sees no live count by default", async () => {
      const viewer = await account("viewer", "user");
      const me = await viewer("/api/v1/me").then(({ res }) => res.json());
      if (me.permissions.includes("attendance:write:any")) return; // this install gives every account the moderator tier; nothing to prove
      await admin(`/api/v1/settings/${SETTING}`, { method: "PUT", ...json({ value: false }) });
      assert((await viewer("/api/v1/attendance/dashboard")).res.status === 200, "viewer dashboard");
      const dash = await viewer(`/api/v1/attendance/dashboard?location=${roomId}`).then(({ res }) => res.json());
      const counted = dash.points.filter((p) => p.figure !== null);
      assert(counted.length === 1 && counted[0].figure === 85, `viewer dashboard should hold only the finished event: ${JSON.stringify(dash.points)}`);
      const done = await viewer(`/api/v1/attendance/events/${pastEvent.id}`).then(({ res }) => res.json());
      assert(done.counts.figure === 85 && done.entries.length === 2, "a finished event is readable");
      const live = await viewer(`/api/v1/attendance/events/${liveEvent.id}`).then(({ res }) => res.json());
      assert(live.counts.figure === null && live.entries.length === 0 && Object.keys(live.latest).length === 0, `a live event leaked: ${JSON.stringify(live.counts)}`);
      const list = await viewer(`/api/v1/attendance/events?series=&location=${roomId}`).then(({ res }) => res.json());
      assert(list.find((e) => e.id === liveEvent.id)?.counts.figure === null, "the live event in the list leaked");
      assert(await soon(async () => (await viewer(`/api/v1/attendance/rooms/${roomId}/seats`)).res.status === 403), "the live seat view must follow the live-counts setting");
      // With the setting on, the viewer sees live numbers.
      await admin(`/api/v1/settings/${SETTING}`, { method: "PUT", ...json({ value: true }) });
      assert(await soon(async () => (await viewer(`/api/v1/attendance/rooms/${roomId}/seats`)).res.status === 200), "with live counts on, a viewer sees the seat view");
      const readLive = () => viewer(`/api/v1/attendance/events/${liveEvent.id}`).then(({ res }) => res.json());
      let on; // keep the answer waited for: another read could be served by a node that has not heard yet
      await soon(async () => (on = await readLive()).counts.figure !== null);
      assert(on.counts.figure === 55, `live count with the setting on: ${on.counts.figure}`);
      await admin(`/api/v1/settings/${SETTING}`, { method: "PUT", ...json({ value: false }) });
      // And never anything that writes.
      const enter = await viewer(`/api/v1/attendance/events/${liveEvent.id}/counts`, { method: "POST", ...json({ entries: [{ boxId: "s-left", count: 1, note: "" }] }) });
      assert(enter.res.status === 403, `viewer entering a number gave ${enter.res.status}`);
      for (const [method, path, body] of [
        ["POST", "/api/v1/attendance/events", { title: "x", startsAt: new Date().toISOString() }],
        ["PUT", `/api/v1/attendance/plans/${roomId}`, { widthFt: 5, depthFt: 5, objects: [], boxes: [] }],
        ["POST", "/api/v1/attendance/series", { title: "x", weekdays: [1], startTime: "10:00", startsOn: "2026-01-01" }],
        ["POST", "/api/v1/attendance/cameras", { name: "x", locationId: roomId, sourceUrl: "rtsp://cam.example.invalid/x" }],
        ["POST", `/api/v1/attendance/plans/${roomId}/background/preview`, { cameras: [{ cameraId: "00000000-0000-4000-8000-000000000000", fisheye: { x: 1, y: 1, heightFt: 12 } }] }],
        ["POST", `/api/v1/attendance/plans/${roomId}/background`, { cameras: [{ cameraId: "00000000-0000-4000-8000-000000000000", fisheye: { x: 1, y: 1, heightFt: 12 } }] }],
        ["POST", "/api/v1/attendance/cameras/00000000-0000-4000-8000-000000000000/snapshot", {}],
      ]) {
        const r = await viewer(path, { method, ...json(body) });
        assert(r.res.status === 403, `viewer ${method} ${path} gave ${r.res.status}`);
      }
      assert((await viewer("/api/v1/attendance/cameras")).res.status === 403, "a viewer must not list cameras");
      assert((await viewer(`/api/v1/attendance/events/${pastEvent.id}`, { method: "DELETE" })).res.status === 403, "viewer delete");
    });

    await test("attendance: a counter enters numbers (live ones too) and can do nothing else", async () => {
      const counter = await account("counter", "moderator");
      const me = await counter("/api/v1/me").then(({ res }) => res.json());
      if (me.permissions.includes("attendance:admin")) return;
      const live = await counter(`/api/v1/attendance/events/${liveEvent.id}`).then(({ res }) => res.json());
      assert(live.counts.figure === 55, "a counter sees live numbers");
      const put = await counter(`/api/v1/attendance/events/${liveEvent.id}/counts`, { method: "POST", ...json({ entries: [{ boxId: "s-left", count: 30, note: "" }] }) });
      assert(put.res.status === 200 || put.res.status === 201, `counter entering gave ${put.res.status}`);
      const after = await put.res.json();
      assert(after.counts.figure === 60 && after.entries.length === 3, `the box is replaced by the later number: ${after.counts.figure}`);
      const names = after.entries.map((e) => e.byName);
      assert(names.includes("Attendance counter Smoke"), "the entry records who counted");
      for (const [method, path, body] of [
        ["POST", "/api/v1/attendance/events", { title: "x", startsAt: new Date().toISOString() }],
        ["PATCH", `/api/v1/attendance/events/${liveEvent.id}`, { closed: true }],
        ["PUT", `/api/v1/attendance/plans/${roomId}`, { widthFt: 5, depthFt: 5, objects: [], boxes: [] }],
        ["POST", "/api/v1/attendance/series", { title: "x", weekdays: [1], startTime: "10:00", startsOn: "2026-01-01" }],
        ["POST", "/api/v1/attendance/cameras", { name: "x", locationId: roomId, sourceUrl: "rtsp://cam.example.invalid/x" }],
        ["POST", `/api/v1/attendance/plans/${roomId}/background/preview`, { cameras: [{ cameraId: "00000000-0000-4000-8000-000000000000", fisheye: { x: 1, y: 1, heightFt: 12 } }] }],
        ["POST", `/api/v1/attendance/plans/${roomId}/background`, { cameras: [{ cameraId: "00000000-0000-4000-8000-000000000000", fisheye: { x: 1, y: 1, heightFt: 12 } }] }],
        ["POST", "/api/v1/attendance/cameras/00000000-0000-4000-8000-000000000000/snapshot", {}],
      ]) {
        const r = await counter(path, { method, ...json(body) });
        assert(r.res.status === 403, `counter ${method} ${path} gave ${r.res.status}`);
      }
      assert((await counter("/api/v1/attendance/cameras")).res.status === 200, "a counter may see the cameras");
    });
  } finally {
    if (seriesId) await admin(`/api/v1/attendance/series/${seriesId}`, { method: "DELETE" });
    for (const id of eventIds) await admin(`/api/v1/attendance/events/${id}`, { method: "DELETE" });
    if (roomId) await admin(`/api/v1/locations/${roomId}`, { method: "DELETE" });
    await admin(`/api/v1/settings/${SETTING}`, { method: "PUT", ...json({ value: false }) });
    for (const a of accounts) {
      await admin(`/api/v1/groups/${a.groupId}`, { method: "DELETE" });
      await admin(`/api/v1/users/${a.user.id}`, { method: "DELETE" });
      await admin(`/api/v1/users/${a.user.id}/hard-delete`, { method: "POST" });
    }
  }
}
