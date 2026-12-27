"use client";

import { useState } from "react";
import type { SignageMedia } from "@lampstand/shared";
import { FollowCardHeader, useFollowCard } from "@/components/follow-card";

interface Previewed {
  /** The playlist item's key: one file can be in a playlist twice. */
  key: string;
  name: string;
  detail: string;
  /** The file to show (for a folder item, the one that stands for it). */
  media: PreviewMedia;
}

type PreviewMedia = Pick<SignageMedia, "id" | "kind" | "width" | "height">;

/** Long enough that moving the mouse down the list opens nothing. */
const REST_MS = 400;
const MAX_WIDTH = 800;
/** The card's padding, border and top line, and the space kept from the window's edges. */
const FRAME = 18;
const AROUND = 70;

const keyOf = (p: Previewed) => p.key;
const ratioOf = (m: PreviewMedia) => (m.width && m.height ? m.width / m.height : 16 / 9);

/** As large as the window and the picture's shape allow, so a portrait picture is not cut off. */
function widthOf({ media }: Previewed): number {
  const byHeight = (window.innerHeight - AROUND) * ratioOf(media);
  return Math.max(200, Math.min(MAX_WIDTH, byHeight)) + FRAME;
}

const render = (p: Previewed) => (
  <>
    <FollowCardHeader name={p.name} detail={p.detail} />
    <Picture key={p.media.id} media={p.media} />
  </>
);

/** The thumbnail at once, then the full picture over it. A video has only its still. The box has its size before either loads. */
function Picture({ media }: { media: PreviewMedia }) {
  const [loaded, setLoaded] = useState(false);
  const base = `/api/signage/media/${media.id}`;
  const cls = "absolute inset-0 h-full w-full object-contain";
  return (
    <div className="relative overflow-hidden rounded-sm bg-slate-100 dark:bg-slate-800" style={{ aspectRatio: ratioOf(media) }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {loaded ? null : <img src={`${base}/thumb`} alt="" className={cls} />}
      {media.kind === "image" ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={`${base}/file`} alt="" className={`${cls} ${loaded ? "" : "opacity-0"}`} onLoad={() => setLoaded(true)} />
      ) : null}
    </div>
  );
}

/** A larger look at an item's picture while the mouse rests on it. */
export function useMediaPreview() {
  return useFollowCard<Previewed>({ keyOf, render, widthOf, delayMs: REST_MS, testId: "media-preview" });
}
