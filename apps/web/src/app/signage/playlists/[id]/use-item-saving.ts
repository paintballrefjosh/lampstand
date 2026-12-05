"use client";

import { useEffect, useRef, useState } from "react";

const TYPING_PAUSE_MS = 900;

/**
 * Saves a playlist's items as they change. One request at a time, each with the items as they are when it starts, so an
 * older save can never land on top of a newer one. A failed save is shown and sent again by the next change or `retry`.
 */
export function useItemSaving(send: () => Promise<void>) {
  const [state, setState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [error, setError] = useState<string | null>(null);
  const sendRef = useRef(send);
  sendRef.current = send;
  const queue = useRef<Promise<void>>(Promise.resolve());
  const waiting = useRef(false);
  const running = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function stopTimer() {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }

  function flush() {
    stopTimer();
    if (!waiting.current) return;
    queue.current = queue.current.then(async () => {
      if (!waiting.current) return;
      waiting.current = false;
      running.current = true;
      setState("saving");
      try {
        await sendRef.current();
        setError(null);
        setState(waiting.current ? "saving" : "saved");
      } catch (e) {
        setError((e as Error).message);
        setState("failed");
      } finally {
        running.current = false;
      }
    });
  }

  function changed(typed: boolean) {
    waiting.current = true;
    setState("saving");
    stopTimer();
    if (typed) timer.current = setTimeout(flush, TYPING_PAUSE_MS);
    else flush();
  }

  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => {
    const leaving = (e: BeforeUnloadEvent) => {
      if (waiting.current || running.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", leaving);
    return () => {
      window.removeEventListener("beforeunload", leaving);
      // Moving to another page of the app: send what is still waiting.
      flushRef.current();
    };
  }, []);

  return {
    state,
    error,
    changed,
    flush,
    retry: () => changed(false),
    /** Drop what has not been sent (the playlist is being deleted). */
    cancel: () => {
      stopTimer();
      waiting.current = false;
    },
  };
}
