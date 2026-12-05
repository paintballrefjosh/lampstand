"use client";

import { useEffect, useRef } from "react";

/**
 * Placed inside the sticky header or footer. Publishes that bar's height as a CSS variable on <html>, so other sticky or
 * bottom-anchored things and in-page jumps stay clear of it (the header wraps to more rows on narrow screens), and marks the
 * bar `data-scrolled` once the page has moved, for a bar that is transparent at the top.
 */
export function ChromeHeight({ name }: { name: "--header-h" | "--footer-h" }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const bar = ref.current?.parentElement;
    if (!bar) return;
    const root = document.documentElement;
    const measure = () => root.style.setProperty(name, `${bar.offsetHeight}px`);
    const onScroll = () => bar.toggleAttribute("data-scrolled", window.scrollY > 0);
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    measure();
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", onScroll);
      root.style.removeProperty(name);
      bar.removeAttribute("data-scrolled");
    };
  }, [name]);
  return <span ref={ref} hidden />;
}
