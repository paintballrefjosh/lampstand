import { CLIENT_IP_KEYS } from "@lampstand/shared";

/**
 * Settings the installer chose, passed to the seed through `.env` (install.sh `write_env`). The seed stores each one only
 * when the settings table has no row for it yet, so a re-run (an upgrade, `make db-seed`) never undoes what an admin set
 * later in the app. Anything else at runtime belongs in the settings table, not `.env`.
 */
export function installSettingsFromEnv(env: Record<string, string | undefined>): Array<{ key: string; value: unknown }> {
  const out: Array<{ key: string; value: unknown }> = [];
  if (/^(true|yes|1|on)$/i.test(env.SEED_TRUSTED_PROXIES_STRICT?.trim() ?? "")) out.push({ key: CLIENT_IP_KEYS.strict, value: true });
  return out;
}
