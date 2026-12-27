/** Why the API refused, in its own words; `fallback` and the status when it did not say. */
export async function apiMessage(r: Response, fallback: string): Promise<string> {
  const body = (await r.json().catch(() => null)) as { message?: unknown } | null;
  return typeof body?.message === "string" && body.message ? body.message : `${fallback} (${r.status})`;
}
