import { describe, expect, it } from "vitest";
import { newTotpSecret, totpMatchStep, totpNow, totpUri } from "../src/auth/otp";

describe("totp helpers", () => {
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
});
