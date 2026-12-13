import { describe, expect, it } from "vitest";
import { CLIENT_IP_KEYS, resolveClientIpPolicy } from "@lampstand/shared";
import { installSettingsFromEnv } from "../src/scripts/seed-settings";

describe("installSettingsFromEnv", () => {
  it("turns strict proxy mode on when the installer chose it", () => {
    expect(installSettingsFromEnv({ SEED_TRUSTED_PROXIES_STRICT: "true" })).toEqual([{ key: CLIENT_IP_KEYS.strict, value: true }]);
    expect(installSettingsFromEnv({ SEED_TRUSTED_PROXIES_STRICT: "yes" })).toHaveLength(1);
  });

  it("stores nothing when it was not chosen", () => {
    for (const v of [undefined, "", "false", "no", "0"]) expect(installSettingsFromEnv({ SEED_TRUSTED_PROXIES_STRICT: v }), String(v)).toEqual([]);
  });

  it("strict with no proxy list takes the address that connected (one server, nothing in front)", () => {
    const [row] = installSettingsFromEnv({ SEED_TRUSTED_PROXIES_STRICT: "true" });
    expect(resolveClientIpPolicy({ trustedProxies: "", strict: row!.value })).toEqual({ mode: "strict", cidrs: [], fromEnv: false });
    expect(resolveClientIpPolicy({ trustedProxies: "", strict: undefined }).mode).toBe("any");
  });
});
