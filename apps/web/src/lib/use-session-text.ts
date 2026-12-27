"use client";

import { useCallback, useSyncExternalStore } from "react";

// What this tab holds; sessionStorage carries it over a reload. Kept here too, so it still works where storage is blocked.
const held = new Map<string, string>();
const listeners = new Set<() => void>();

function read(key: string): string {
  let v = held.get(key);
  if (v === undefined) {
    try {
      v = window.sessionStorage.getItem(key) ?? "";
    } catch {
      v = "";
    }
    held.set(key, v);
  }
  return v;
}

function write(key: string, value: string): void {
  held.set(key, value);
  try {
    if (value) window.sessionStorage.setItem(key, value);
    else window.sessionStorage.removeItem(key);
  } catch {
    // Storage blocked or full: kept until the page is reloaded.
  }
  for (const l of listeners) l();
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** A text (a search, a filter) that is still there when the person comes back to the page in the same browser tab. */
export function useSessionText(key: string): [string, (value: string) => void] {
  const value = useSyncExternalStore(subscribe, () => read(key), () => "");
  const set = useCallback((v: string) => write(key, v), [key]);
  return [value, set];
}
