import { errorText } from "@/components/assets-ui";

/** A read's outcome: the data, or the API's one-line message with its status (0 when the API could not be reached). */
export type Loaded<T> = { kind: "ok"; data: T } | { kind: "error"; status: number; message: string };

/** GET a load-balancer route through the web proxy. Never throws: a page shows the message instead. */
export async function loadJson<T>(url: string): Promise<Loaded<T>> {
  try {
    const r = await fetch(url, { credentials: "same-origin", cache: "no-store" });
    const body = (await r.json().catch(() => null)) as unknown;
    if (!r.ok) return { kind: "error", status: r.status, message: errorText(body, r.status) };
    return { kind: "ok", data: body as T };
  } catch {
    return { kind: "error", status: 0, message: "Lampstand could not be reached." };
  }
}

/** The text a failed read shows, with a hint for the statuses people can act on. */
export function readProblem(l: { status: number; message: string }): string {
  if (l.status === 403) return "Your groups do not include this.";
  if (l.status === 404) return "Not found. It may have been removed.";
  return l.message;
}

/** Turn a date from the API into local text. */
export function when(iso: string | null | undefined): string {
  if (!iso) return "never";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
}
