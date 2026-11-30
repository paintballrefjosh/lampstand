"use client";

import { apiMessage } from "./lb-logic";

/**
 * The browser's calls to the load balancer API, through the module's proxy (`/api/load-balancers/...`, which relays to
 * `/api/v1/load-balancers/...`). Never throws: a failure comes back as `{ ok: false, message }` for the page to show.
 */
export type LbResult<T> = { ok: true; data: T } | { ok: false; status: number; message: string };

export async function lbCall<T>(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<LbResult<T>> {
  try {
    const res = await fetch(`/api/load-balancers/${path}`, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }
    if (!res.ok) return { ok: false, status: res.status, message: apiMessage(parsed, res.status) };
    return { ok: true, data: parsed as T };
  } catch {
    return { ok: false, status: 0, message: "Lampstand could not be reached. Check the connection and try again." };
  }
}
