"use client";

import { useEffect, useRef } from "react";

const GLYPHS = "ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789";
const CELL = 18;
const FRAME_MS = 70;

/**
 * Falling characters behind the page. Drawn only when the person has not asked for reduced motion
 * (it follows a change of that setting while open), stops while the tab is hidden, and never takes
 * pointer events or screen reader attention. The panels in front are opaque, so reading contrast
 * does not depend on it.
 */
export function Rain({ className }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    let timer: ReturnType<typeof setTimeout> | null = null;
    let drops: number[] = [];
    let trail = "rgba(25,255,112,0.28)";
    let head = "rgba(210,255,220,0.8)";
    let frames = 0;

    const size = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(window.innerWidth * dpr);
      canvas.height = Math.floor(window.innerHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const cols = Math.ceil(window.innerWidth / CELL);
      drops = Array.from({ length: cols }, () => Math.floor(Math.random() * -40));
    };
    const colors = () => {
      const cs = getComputedStyle(canvas);
      trail = cs.getPropertyValue("--rain").trim() || trail;
      head = cs.getPropertyValue("--rain-head").trim() || head;
    };
    const clear = () => ctx.clearRect(0, 0, canvas.width, canvas.height);

    const draw = () => {
      if (frames++ % 40 === 0) colors();
      // Fade what is there (the canvas is transparent, so erase a little instead of painting a color over it).
      ctx.globalCompositeOperation = "destination-out";
      ctx.fillStyle = "rgba(0,0,0,0.12)";
      ctx.fillRect(0, 0, window.innerWidth, window.innerHeight);
      ctx.globalCompositeOperation = "source-over";
      ctx.font = `${CELL - 4}px monospace`;
      for (let i = 0; i < drops.length; i++) {
        const y = drops[i]! * CELL;
        const ch = GLYPHS[Math.floor(Math.random() * GLYPHS.length)]!;
        ctx.fillStyle = trail;
        ctx.fillText(ch, i * CELL, y);
        ctx.fillStyle = head;
        ctx.fillText(ch, i * CELL, y + 0.5);
        if (y > window.innerHeight && Math.random() > 0.975) drops[i] = 0;
        else drops[i]!++;
      }
    };

    const loop = () => {
      if (!document.hidden) draw();
      timer = setTimeout(loop, FRAME_MS);
    };
    const start = () => {
      if (timer || media.matches) return;
      size();
      colors();
      loop();
    };
    const stop = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      clear();
    };
    const onMedia = () => (media.matches ? stop() : start());

    start();
    media.addEventListener("change", onMedia);
    window.addEventListener("resize", size);
    return () => {
      stop();
      media.removeEventListener("change", onMedia);
      window.removeEventListener("resize", size);
    };
  }, []);

  return <canvas ref={ref} className={className} aria-hidden="true" />;
}
