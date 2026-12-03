"use client";

import { ThemeProvider as NextThemesProvider } from "next-themes";
import type { ReactNode } from "react";

export function ThemeProvider({
  children,
  nonce,
  defaultTheme,
}: {
  children: ReactNode;
  nonce?: string;
  /** The site's `site.color_theme`. */
  defaultTheme: string;
}) {
  return (
    // The site's default applies until this browser has chosen with the toggle.
    <NextThemesProvider attribute="class" defaultTheme={defaultTheme} enableSystem disableTransitionOnChange nonce={nonce}>
      {children}
    </NextThemesProvider>
  );
}
