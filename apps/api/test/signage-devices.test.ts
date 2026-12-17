import { describe, expect, it } from "vitest";
import {
  FORGET_FAILED_PREFIX,
  FORGET_WAIT_MS,
  buildApplyConfig,
  buildScreenCheck,
  canonicalJson,
  deviceProblems,
  expandCidr,
  forgetVerdict,
  hostnameFor,
  identifyCodes,
  inBulkWindow,
  isPrivateUnicast,
  isRaspberryPiMac,
  isLikelyPi,
  judgeEvidence,
  nameMatchesPattern,
  needsAttention,
  parseBulkWindow,
  parseCidrList,
  readSignageSecurity,
  screenCheckIssues,
  validateSettingValue,
  SIGNAGE_KEYS,
  type DeviceProblemInput,
  type SignageManifest,
} from "@lampstand/shared";

describe("signage discovery rules", () => {
  it("recognizes Raspberry Pi MAC prefixes in any spelling", () => {
    expect(isRaspberryPiMac("b8:27:eb:12:34:56")).toBe(true);
    expect(isRaspberryPiMac("D83ADD123456")).toBe(true);
    expect(isRaspberryPiMac("2c-cf-67-00-00-01")).toBe(true);
    expect(isRaspberryPiMac("00:11:22:33:44:55")).toBe(false);
    expect(isRaspberryPiMac(null)).toBe(false);
  });

  it("lists only the strong evidence as likely Pis", () => {
    expect(["pi_mac", "name", "setup_banner"].every((e) => isLikelyPi(e as never))).toBe(true);
    expect(isLikelyPi("ssh_debian")).toBe(false);
    expect(isLikelyPi("ssh_other")).toBe(false);
  });

  it("ranks the evidence: MAC, then name, then a Debian banner", () => {
    expect(judgeEvidence({ mac: "DC:A6:32:00:00:01", name: null, banner: null, namePattern: "" }).evidence).toBe("pi_mac");
    expect(judgeEvidence({ mac: null, name: "raspberrypi", banner: null, namePattern: "" }).evidence).toBe("name");
    expect(judgeEvidence({ mac: null, name: "tv-lobby", banner: null, namePattern: "tv-*" }).evidence).toBe("name");
    expect(judgeEvidence({ mac: null, name: "printer", banner: "SSH-2.0-OpenSSH_10.0p2 Debian-7", namePattern: "tv-*" }).evidence).toBe("ssh_debian");
    expect(judgeEvidence({ mac: null, name: null, banner: "SSH-2.0-Cisco-1.25", namePattern: "" }).evidence).toBe("ssh_other");
    // A known network card that is not a Pi's (a VMware VM) is not "could be a Pi", whatever the banner says.
    expect(judgeEvidence({ mac: "00:50:56:9F:E1:7C", name: "plex", banner: "SSH-2.0-OpenSSH_9.2p1 Debian-2", namePattern: "tv-*" }).evidence).toBe("ssh_other");
    expect(judgeEvidence({ mac: "00:50:56:9F:E1:7C", name: "tv-lobby", banner: null, namePattern: "tv-*" }).evidence).toBe("name");
  });

  it("matches name patterns as whole names, case-insensitively, several at once", () => {
    expect(nameMatchesPattern("TV-Lobby", "tv-*")).toBe(true);
    expect(nameMatchesPattern("my-tv-lobby", "tv-*")).toBe(false);
    expect(nameMatchesPattern("pi3", "tv-*, pi?")).toBe(true);
    expect(nameMatchesPattern("a.b", "a?b")).toBe(true);
    expect(nameMatchesPattern("anything", "")).toBe(false);
  });

  it("expands a subnet to its host addresses, private only, at most a /22", () => {
    const r = expandCidr("10.20.30.0/30");
    expect(r).toEqual({ ips: ["10.20.30.1", "10.20.30.2"] });
    const s24 = expandCidr("192.168.1.77/24");
    expect("ips" in s24 && s24.ips.length).toBe(254);
    expect("ips" in s24 && s24.ips[0]).toBe("192.168.1.1");
    expect(expandCidr("10.0.0.0/21")).toHaveProperty("error");
    expect(expandCidr("8.8.8.0/24")).toHaveProperty("error");
    expect(expandCidr("10.0.0.5/32")).toEqual({ ips: ["10.0.0.5"] });
    expect(expandCidr("nonsense")).toHaveProperty("error");
  });

  it("accepts only private unicast addresses", () => {
    for (const ip of ["10.1.2.3", "172.16.0.1", "172.31.255.254", "192.168.0.1", "100.64.0.1"]) expect(isPrivateUnicast(ip)).toBe(true);
    for (const ip of ["127.0.0.1", "169.254.1.1", "8.8.8.8", "172.32.0.1", "224.0.0.1", "1.2.3"]) expect(isPrivateUnicast(ip)).toBe(false);
  });
});

describe("signage identify codes", () => {
  it("gives every device its own three-digit code", () => {
    const codes = identifyCodes(30);
    expect(new Set(codes).size).toBe(30);
    for (const c of codes) expect(c).toMatch(/^[1-9]\d\d$/);
    expect(() => identifyCodes(901)).toThrow();
    expect(identifyCodes(900)).toHaveLength(900);
  });
});

describe("signage security settings", () => {
  it("fills safe defaults and ignores nonsense", () => {
    const s = readSignageSecurity(() => undefined);
    expect(s).toMatchObject({ loginAccount: "dedicated", lockSetupPassword: false, refusePasswordLogin: false, refuseRootLogin: false, allowOnlyLogin: false, onlyDashboard: false, restrictKey: false, readOnlyRoot: true, firewall: false, setHostname: true });
    expect(readSignageSecurity((k) => (k === SIGNAGE_KEYS.loginAccount ? "root" : undefined)).loginAccount).toBe("dedicated");
  });

  it("builds the config the Pi receives; 'only the dashboard' off means any address", () => {
    const s = readSignageSecurity((k) => (k === SIGNAGE_KEYS.extraSources ? "10.0.5.0/24, 10.0.9.9" : undefined));
    const c = buildApplyConfig({ ...s, onlyDashboard: true }, { setupUser: "pi", dashboardSources: ["10.1.1.10/32"], timezone: "America/Chicago", deviceName: "Lobby TV #1", authorizedKeys: ["ssh-ed25519 AAAA"] });
    expect(c.onlyFrom).toEqual(["10.0.5.0/24", "10.0.9.9/32", "10.1.1.10/32"]);
    expect(c.hostname).toBe("lobby-tv-1");
    expect(buildApplyConfig({ ...s, onlyDashboard: false }, { setupUser: "pi", dashboardSources: ["10.1.1.10/32"], timezone: "UTC", deviceName: "x", authorizedKeys: [] }).onlyFrom).toEqual([]);
  });

  it("by default leaves the Pi's own SSH login rules alone, and only writes one when it is to be refused", () => {
    const ctx = { setupUser: "pi", dashboardSources: [], timezone: "UTC", deviceName: "x", authorizedKeys: [] };
    const d = buildApplyConfig(readSignageSecurity(() => undefined), ctx);
    expect([d.passwordLogin, d.rootLogin]).toEqual([null, null]);
    const strict = buildApplyConfig({ ...readSignageSecurity(() => undefined), refusePasswordLogin: true, refuseRootLogin: true }, ctx);
    expect([strict.passwordLogin, strict.rootLogin]).toEqual([false, false]);
  });

  it("writes canonical JSON with sorted keys", () => {
    expect(canonicalJson({ b: 1, a: [{ d: true, c: null }] })).toBe('{"a":[{"c":null,"d":true}],"b":1}');
  });

  it("validates the settings the way the API will", () => {
    expect(validateSettingValue(SIGNAGE_KEYS.loginAccount, "setup")).toBeNull();
    expect(validateSettingValue(SIGNAGE_KEYS.loginAccount, "root")).not.toBeNull();
    expect(validateSettingValue(SIGNAGE_KEYS.extraSources, "10.0.0.0/8, nope")).toContain("nope");
    expect(validateSettingValue(SIGNAGE_KEYS.osUpdateWindow, "Tue 02:00-04:00")).toBeNull();
    expect(validateSettingValue(SIGNAGE_KEYS.osUpdateWindow, "whenever")).not.toBeNull();
    expect(validateSettingValue(SIGNAGE_KEYS.setupUsername, "Pi User")).not.toBeNull();
    expect(validateSettingValue(SIGNAGE_KEYS.bulkWindow, "23:00-05:00")).toBeNull();
  });

  it("parses address lists and time windows", () => {
    expect(parseCidrList("10.0.0.1 10.0.0.0/24,bad")).toEqual({ cidrs: ["10.0.0.1/32", "10.0.0.0/24"], bad: ["bad"] });
    const w = parseBulkWindow("23:00-05:00")!;
    expect(inBulkWindow(w, 23 * 60 + 5)).toBe(true);
    expect(inBulkWindow(w, 4 * 60)).toBe(true);
    expect(inBulkWindow(w, 12 * 60)).toBe(false);
    expect(hostnameFor("!!!")).toBeNull();
  });
});

describe("signage needs attention", () => {
  const now = new Date("2026-11-08T16:00:00Z");
  const base: DeviceProblemInput = {
    status: "active",
    enabled: true,
    lastSeenAt: new Date(now.getTime() - 30_000),
    lastError: null,
    hostKeyMismatch: false,
    settingsApplied: true,
    keyOutOfDate: false,
    manifestApplied: 4,
    manifestWanted: 4,
    manifestWantedSince: null,
    shouldBeOn: true,
    hasScreen: true,
    latest: { clockSynced: true, playerRunning: true, diskFreeMb: 5000, diskTotalMb: 30000 },
    agentOutOfDate: false,
    currentAgent: "1.0.0",
  };

  it("is empty for a healthy device and for one switched off", () => {
    expect(deviceProblems(base, now)).toEqual([]);
    expect(deviceProblems({ ...base, enabled: false, lastSeenAt: null }, now)).toEqual([]);
  });

  it("reports offline as critical while the TV should be on, a warning otherwise, and nothing else then", () => {
    const off = deviceProblems({ ...base, lastSeenAt: new Date(now.getTime() - 10 * 60_000), settingsApplied: false }, now);
    expect(off).toHaveLength(1);
    expect(off[0]).toMatchObject({ code: "offline", severity: "critical" });
    expect(deviceProblems({ ...base, lastSeenAt: null, shouldBeOn: false }, now)[0]).toMatchObject({ code: "offline", severity: "warning" });
  });

  it("states a hot Pi in the site's temperature unit", () => {
    const hot = { ...base, latest: { ...base.latest, cpuTempC: 85 } };
    expect(deviceProblems(hot, now).find((p) => p.code === "temperature")!.message).toBe("Running hot (185°F)");
    expect(deviceProblems(hot, now, "C").find((p) => p.code === "temperature")!.message).toBe("Running hot (85°C)");
    expect(deviceProblems(hot, now, "F").find((p) => p.code === "temperature")!.message).toBe("Running hot (185°F)");
    expect(deviceProblems({ ...base, latest: { ...base.latest, cpuTempC: 60 } }, now, "F").some((p) => p.code === "temperature")).toBe(false);
  });

  it("lists drift, content behind, hardware and TV problems, most serious first", () => {
    const p = deviceProblems(
      {
        ...base,
        settingsApplied: false,
        manifestApplied: 3,
        manifestWantedSince: new Date(now.getTime() - 2 * 3_600_000),
        latest: { clockSynced: false, playerRunning: false, underVoltage: true, diskFreeMb: 1000, diskTotalMb: 30000, tvError: "no answer on 8060", missingMedia: 2, osUpdatesPending: 4 },
        agentOutOfDate: true,
      },
      now,
    );
    expect(p.map((x) => x.code)).toEqual(["player", "settings", "behind", "tv", "power", "disk", "clock", "os_updates", "agent"]);
    expect(p.find((x) => x.code === "behind")!.message).toContain("2 files");
    expect(needsAttention(p)).toBe(true);
    expect(needsAttention(deviceProblems({ ...base, hasScreen: false }, now))).toBe(false);
  });

  it("shows a failed or interrupted OS update, and says when automatic updates are off", () => {
    const latest = { ...base.latest, osUpdatesPending: 2, osUpdateState: "failed: the update was interrupted, after 2 tries" };
    const p = deviceProblems({ ...base, latest, osUpdatesOff: true }, now);
    expect(p.map((x) => x.code)).toEqual(["os_update_failed", "os_updates"]);
    expect(p[1]!.message).toContain("automatic updates are off");
  });

  it("puts automatic OS updates in the apply config only when they are off", () => {
    const ctx = { setupUser: "pi", dashboardSources: [], timezone: "America/Chicago", deviceName: "tv", authorizedKeys: [] };
    expect("osUpdates" in buildApplyConfig(readSignageSecurity(() => undefined), ctx)).toBe(false);
    expect(buildApplyConfig(readSignageSecurity((k) => (k === SIGNAGE_KEYS.osUpdates ? false : undefined)), ctx).osUpdates).toBe(false);
  });

  it("reports setup failures and a changed host key even when not active", () => {
    const p = deviceProblems({ ...base, status: "failed", lastError: "apt failed", hostKeyMismatch: true }, now);
    expect(p.map((x) => x.code)).toEqual(["setup_failed", "host_key"]);
  });
});

describe("signage forget waits for the reset", () => {
  const progress = (over: Partial<{ phase: string | null; bootId: string; readOnlyRoot: boolean }> = {}) => ({ phase: "running", startedBootId: "boot-1", bootId: "boot-1", readOnlyRoot: false, log: [], ...over });

  it("waits while the Pi has not restarted yet, or is not answering", () => {
    expect(forgetVerdict("boot-1", progress(), 60_000)).toEqual({ wait: true });
    expect(forgetVerdict("boot-1", null, 60_000)).toEqual({ wait: true });
  });

  it("waits while phase two runs after the restart that lifted the read-only root", () => {
    expect(forgetVerdict("boot-1", progress({ phase: "after-boot", bootId: "boot-2" }), 120_000)).toEqual({ wait: true });
  });

  it("stops at once when the Pi restarted and the note of the reset was lost (the tv1-pi case)", () => {
    const v = forgetVerdict("boot-1", progress({ phase: null, bootId: "boot-2", readOnlyRoot: true }), 120_000);
    expect(v.wait).toBe(false);
    expect(!v.wait && v.reason).toMatch(/did not carry on/);
  });

  it("stops at once when the read-only root is still on after the restart", () => {
    const v = forgetVerdict("boot-1", progress({ phase: "after-boot", bootId: "boot-2", readOnlyRoot: true }), 120_000);
    expect(!v.wait && v.reason).toMatch(/read-only root still on/);
  });

  it("gives up after the wait, whatever the Pi says, and an agent without a boot id only ever waits until then", () => {
    expect(forgetVerdict(null, progress({ phase: null, bootId: "boot-2" }), 60_000)).toEqual({ wait: true });
    const v = forgetVerdict("boot-1", progress(), FORGET_WAIT_MS);
    expect(!v.wait && v.reason).toMatch(/has not restarted after 15 minutes/);
  });

  it("names a failed reset as such, not as a failed setup", () => {
    const now = new Date("2026-11-08T16:00:00Z");
    const d = { status: "failed" as const, enabled: true, lastSeenAt: null, lastError: `${FORGET_FAILED_PREFIX}x`, hostKeyMismatch: false, settingsApplied: true, keyOutOfDate: false, manifestApplied: null, manifestWanted: null, manifestWantedSince: null, shouldBeOn: null, hasScreen: false, latest: null, agentOutOfDate: false, currentAgent: null };
    expect(deviceProblems(d, now)[0]!.message).toBe(`${FORGET_FAILED_PREFIX}x`);
    expect(deviceProblems({ ...d, status: "resetting", lastError: null }, now)[0]!.message).toMatch(/Being reset/);
  });
});

describe("signage screen check", () => {
  const now = new Date("2026-12-06T16:00:00Z");
  const min = (n: number) => new Date(now.getTime() - n * 60_000);
  const base: DeviceProblemInput = {
    status: "active",
    enabled: true,
    lastSeenAt: new Date(now.getTime() - 30_000),
    lastError: null,
    hostKeyMismatch: false,
    settingsApplied: true,
    keyOutOfDate: false,
    manifestApplied: 4,
    manifestWanted: 4,
    manifestWantedSince: null,
    shouldBeOn: true,
    hasScreen: true,
    latest: { clockSynced: true, playerRunning: true, tvPower: "on", nowPlaying: { source: "schedule:abc", playlist: "p~1", media: "m" }, diskFreeMb: 5000, diskTotalMb: 30000 },
    agentOutOfDate: false,
    currentAgent: "1.0.0",
    check: { graceMin: 5, since: min(30), tvShouldBeOn: true, expected: { source: "schedule:abc", name: "Sunday service" } },
  };
  const codes = (d: DeviceProblemInput) => deviceProblems(d, now).map((p) => p.code);

  it("raises nothing for a screen doing what the schedule says", () => {
    expect(codes(base)).toEqual([]);
  });

  it("raises an error when the TV is off but should be on, only after the grace period", () => {
    const off = { ...base, latest: { ...base.latest!, tvPower: "standby" as const } };
    expect(deviceProblems(off, now).find((p) => p.code === "check_tv_off")?.severity).toBe("critical");
    const failed = { ...off, latest: { ...off.latest, tvPower: "unknown" as const, tvOnFailed: true } };
    expect(deviceProblems(failed, now).find((p) => p.code === "tv_on_failed")?.severity).toBe("critical");
    const skew = (clockSkewS: number) => deviceProblems({ ...off, latest: { ...off.latest, clockSkewS } }, now).find((p) => p.code === "clock_skew")?.severity;
    expect([skew(5), skew(-6), skew(60), skew(-61)]).toEqual([undefined, "warning", "warning", "critical"]);
    expect(codes({ ...off, check: { ...base.check!, since: min(3) } })).toEqual([]);
    expect(codes({ ...off, check: { ...base.check!, tvShouldBeOn: false } })).toEqual([]);
    expect(codes({ ...off, latest: { ...off.latest, tvPower: "unknown" } })).toEqual([]);
  });

  it("raises an error when the Pi shows something other than the schedule", () => {
    const wrong = { ...base, latest: { ...base.latest!, nowPlaying: { source: "fallback", playlist: "p~2", media: "m" } } };
    const p = deviceProblems(wrong, now).find((x) => x.code === "check_wrong_content");
    expect(p?.severity).toBe("critical");
    expect(p?.message).toContain("Sunday service");
    expect(codes({ ...wrong, check: { ...base.check!, since: min(2) } })).toEqual([]);
    // Not while the Pi is on an older version of the schedule: the content check says that, once.
    expect(codes({ ...wrong, manifestApplied: 3, manifestWantedSince: min(40) })).toEqual(["check_content"]);
  });

  it("calls content still copying a warning that says so, and anything else not up to date an error", () => {
    const copying = deviceProblems({ ...base, manifestApplied: 3, manifestWantedSince: min(20), latest: { ...base.latest!, missingMedia: 3 } }, now);
    expect(copying.map((p) => [p.code, p.severity])).toEqual([["check_copying", "warning"]]);
    expect(copying[0]!.message).toContain("still copying");
    const stale = deviceProblems({ ...base, manifestApplied: 3, manifestWantedSince: min(20) }, now);
    expect(stale.map((p) => [p.code, p.severity])).toEqual([["check_content", "critical"]]);
    // Inside the grace period (the schedule has only just changed): nothing yet.
    expect(codes({ ...base, manifestApplied: 3, manifestWantedSince: min(2), check: { ...base.check!, since: min(2) } })).toEqual([]);
  });

  it("keeps the old hour-long rule for a screen that is not being checked", () => {
    expect(codes({ ...base, check: null, manifestApplied: 3, manifestWantedSince: min(20) })).toEqual([]);
    expect(codes({ ...base, check: null, manifestApplied: 3, manifestWantedSince: min(90) })).toEqual(["behind"]);
  });

  it("counts against a screen only while it is checked, and never the information-only problems", () => {
    const problems = deviceProblems({ ...base, agentOutOfDate: true, keyOutOfDate: true, latest: { ...base.latest!, playerRunning: false } }, now);
    expect(screenCheckIssues(problems, true).map((p) => p.code)).toEqual(["player"]);
    expect(screenCheckIssues(problems, false)).toEqual([]);
  });
});

describe("buildScreenCheck", () => {
  const at = (iso: string) => new Date(iso);
  const manifest = {
    format: 1,
    version: 3,
    screenId: "s",
    generatedAt: "2026-12-06T03:00:00.000Z",
    validFrom: "2026-12-06T00:00:00.000Z",
    validUntil: "2026-12-20T00:00:00.000Z",
    timezone: "UTC",
    orientation: "landscape",
    media: {},
    playlists: {},
    timeline: [
      { start: "2026-12-06T00:00:00.000Z", end: "2026-12-06T15:00:00.000Z", playlist: "f~1", source: "fallback" },
      { start: "2026-12-06T15:00:00.000Z", end: "2026-12-06T17:00:00.000Z", playlist: "p~1", source: "schedule:abc" },
      { start: "2026-12-06T17:00:00.000Z", end: "2026-12-20T00:00:00.000Z", playlist: "f~1", source: "fallback" },
    ],
    fallbackPlaylist: "f~1",
    powerInitial: null,
    power: [],
    tv: { control: "cec", rokuIp: null, input: null },
  } as unknown as SignageManifest;

  it("starts the grace period at the start of the running entry", () => {
    const c = buildScreenCheck(manifest, at("2026-12-06T15:03:00Z"), 5, null)!;
    expect(c.since?.toISOString()).toBe("2026-12-06T15:00:00.000Z");
    expect(c.tvShouldBeOn).toBe(true);
    expect(c.expected?.source).toBe("schedule:abc");
  });
  it("does not check a fallback with power unmanaged", () => {
    expect(buildScreenCheck(manifest, at("2026-12-06T18:00:00Z"), 5, null)).toBeNull();
  });
  it("restarts the grace period at a content change, and checks power windows", () => {
    expect(buildScreenCheck(manifest, at("2026-12-06T16:00:00Z"), 5, at("2026-12-06T15:58:00Z"))!.since?.toISOString()).toBe("2026-12-06T15:58:00.000Z");
    const powered = { ...manifest, powerInitial: "off", power: [{ at: "2026-12-06T14:30:00.000Z", state: "on" }, { at: "2026-12-06T18:00:00.000Z", state: "off" }] } as unknown as SignageManifest;
    const c = buildScreenCheck(powered, at("2026-12-06T14:40:00Z"), 5, null)!;
    expect(c.tvShouldBeOn).toBe(true);
    expect(c.expected?.source).toBe("fallback");
    expect(c.since?.toISOString()).toBe("2026-12-06T14:30:00.000Z");
    expect(buildScreenCheck(powered, at("2026-12-06T19:00:00Z"), 5, null)).toBeNull();
  });
});

describe("signage display mode", () => {
  const ctx = { setupUser: "pi", dashboardSources: [], timezone: "UTC", deviceName: "x", authorizedKeys: ["ssh-ed25519 AAAA"] };
  const sec = readSignageSecurity(() => undefined);

  it("leaves the default 1080p mode out of the config, so Pis set up before keep their settings hash", () => {
    expect("displayMode" in buildApplyConfig(sec, { ...ctx, displayMode: "1920x1080@60" })).toBe(false);
    expect("displayMode" in buildApplyConfig(sec, ctx)).toBe(false);
    expect(buildApplyConfig(sec, { ...ctx, displayMode: "1280x720@60" }).displayMode).toBe("1280x720@60");
  });

  it("warns when the TV runs at another size than the screen is set to", () => {
    const base: DeviceProblemInput = {
      status: "active", enabled: true, lastSeenAt: new Date("2026-12-06T15:59:30Z"), lastError: null, hostKeyMismatch: false, settingsApplied: true, keyOutOfDate: false,
      manifestApplied: 1, manifestWanted: 1, manifestWantedSince: null, shouldBeOn: true, hasScreen: true, latest: { playerRunning: true, outputMode: "1920x1080" }, agentOutOfDate: false, currentAgent: "1",
    };
    const now = new Date("2026-12-06T16:00:00Z");
    expect(deviceProblems({ ...base, wantedMode: null }, now)).toEqual([]);
    const p = deviceProblems({ ...base, wantedMode: "1280x720@60" }, now);
    expect(p.map((x) => x.code)).toEqual(["display_mode"]);
    expect(p[0]!.message).toContain("1920x1080");
    expect(p[0]!.message).toContain("1280x720");
  });
});
