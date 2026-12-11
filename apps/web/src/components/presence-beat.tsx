"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePoll } from "@/lib/use-poll";

/** How often the page reports in (and, for admins, learns who is online). */
const BEAT_MS = 60_000;

/**
 * Sends the "I am here" heartbeat and, for admins, shows "N users online" in the footer. A beat says `active` only if the
 * person pressed, typed, touched or scrolled since the last one, so a tab left open and untouched stops counting after
 * 15 minutes; a hidden tab sends nothing (`usePoll`). Everyone else's footer shows nothing: the API answers
 * `online: null` unless the person is a user admin.
 */
export function PresenceBeat() {
  const [online, setOnline] = useState<number | null>(null);
  // Loading the page is itself activity.
  const interacted = useRef(true);

  useEffect(() => {
    const mark = () => {
      interacted.current = true;
    };
    const events = ["pointerdown", "keydown", "touchstart", "wheel", "scroll"] as const;
    for (const e of events) window.addEventListener(e, mark, { passive: true, capture: true });
    return () => {
      for (const e of events) window.removeEventListener(e, mark, { capture: true });
    };
  }, []);

  const beat = useCallback(async () => {
    const active = interacted.current;
    interacted.current = false;
    try {
      const res = await fetch("/api/presence", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ active }),
      });
      if (!res.ok) {
        // Not signed in, or not yet allowed in (a password change pending): the next beat tries again.
        interacted.current ||= active;
        return;
      }
      const data = (await res.json()) as { online?: number | null };
      setOnline(typeof data.online === "number" ? data.online : null);
    } catch {
      interacted.current ||= active;
    }
  }, []);
  usePoll(beat, BEAT_MS);

  if (online === null) return null;
  return (
    <span className="whitespace-nowrap" data-testid="users-online">
      {online} {online === 1 ? "user" : "users"} online
    </span>
  );
}
