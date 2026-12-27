import { afterEach, describe, expect, it, vi } from "vitest";
import { newTotpSecret, totpMatchStep, totpNow, totpUri } from "../src/auth/otp";

describe("totp helpers", () => {
  afterEach(() => void vi.useRealTimers());
  it("still accepts a 10-byte secret made by the old library", () => {
    const legacy = "JBSWY3DPEHPK3PXP";
    expect(totpMatchStep(totpNow(legacy), legacy)).toBeTypeOf("number");
    expect(totpMatchStep("000000", legacy)).toBeNull();
  });
  it("makes secrets that verify, and a provisioning uri", () => {
    const s = newTotpSecret();
    expect(totpMatchStep(totpNow(s), s)).toBe(Math.floor(Date.now() / 30000));
    expect(totpUri("a@b.c", "Lampstand", s)).toMatch(/^otpauth:\/\/totp\/Lampstand:a%40b\.c\?secret=/);
  });
  it("accepts the code before the current one, not an older or a future one", () => {
    const s = newTotpSecret();
    vi.useFakeTimers();
    const step = 59_000_000;
    vi.setSystemTime(step * 30_000 + 10_000);
    const code = totpNow(s);
    // The step the code was made for, so accepting it once burns that code and nothing newer.
    for (const later of [0, 19_000, 20_000, 49_000]) {
      vi.setSystemTime(step * 30_000 + 10_000 + later);
      expect(totpMatchStep(code, s), `${later} ms later`).toBe(step);
    }
    for (const at of [step * 30_000 + 60_000, step * 30_000 - 1_000]) {
      vi.setSystemTime(at);
      expect(totpMatchStep(code, s)).toBeNull();
    }
  });
});
