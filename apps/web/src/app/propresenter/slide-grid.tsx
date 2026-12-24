"use client";

import { useEffect, useRef, useState } from "react";
import type { ProPresenterCue, ProPresenterDeck } from "@lampstand/shared";
import { ppUrl } from "./pp-url";

/** Every slide of the active presentation in cue order. `onShow` is set only while clicking is allowed. */
export function SlideGrid({ machineId, deck, current, onShow }: { machineId: string; deck: ProPresenterDeck; current: number | null; onShow: ((index: number) => void) | null }) {
  const list = useRef<HTMLOListElement>(null);

  // Keep the live slide in view as the operator moves through the presentation.
  useEffect(() => {
    if (current === null) return;
    list.current?.querySelector(`[data-cue="${current}"]`)?.scrollIntoView({ block: "nearest" });
  }, [current, deck.uuid]);

  return (
    <ol ref={list} aria-label="Slides" className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {deck.cues.map((c) => (
        <li key={c.index} data-cue={c.index} className="scroll-mt-28 scroll-mb-4">
          <Slide cue={c} src={c.thumbnail === null ? null : ppUrl(machineId, `thumbnail/${deck.uuid}/${c.thumbnail}?v=${deck.version}`)} live={c.index === current} onShow={onShow} />
        </li>
      ))}
    </ol>
  );
}

function Slide({ cue, src, live, onShow }: { cue: ProPresenterCue; src: string | null; live: boolean; onShow: ((index: number) => void) | null }) {
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [src]);
  const body = (
    <>
      <span aria-hidden className="block h-1.5 w-full" style={{ backgroundColor: cue.color ?? "transparent" }} />
      <span className="flex aspect-video w-full items-center justify-center overflow-hidden bg-black">
        {broken || src === null ? (
          <span className="line-clamp-4 whitespace-pre-line px-2 text-center text-xs text-white">{cue.text.trim() || "No picture"}</span>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt={cue.text.trim() || "Slide with no text"} loading="lazy" className="h-full w-full object-contain" onError={() => setBroken(true)} />
        )}
      </span>
      <span className="flex items-start justify-between gap-2 px-2 py-1 text-xs">
        <span className="min-w-0 wrap-break-word text-slate-700 dark:text-slate-200">
          <span className="font-semibold">{cue.index + 1}</span> {cue.group}
          {cue.label ? <span className="text-slate-500 dark:text-slate-400"> · {cue.label}</span> : null}
          {!cue.enabled ? <span className="text-slate-500 dark:text-slate-400"> · disabled</span> : null}
        </span>
        {live ? <span className="shrink-0 rounded-sm bg-amber-300 px-1.5 font-semibold text-slate-900">Showing</span> : null}
      </span>
    </>
  );
  const frame = `block w-full overflow-hidden rounded-md border text-left ${live ? "border-amber-500 ring-4 ring-amber-400" : "border-slate-300 dark:border-slate-700"}`;
  return onShow ? (
    <button type="button" aria-current={live ? "true" : undefined} onClick={() => onShow(cue.index)} className={`${frame} hover:border-brand-500 focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500`}>
      <span className="sr-only">Show slide </span>
      {body}
    </button>
  ) : (
    <div aria-current={live ? "true" : undefined} className={frame}>
      {body}
    </div>
  );
}
