"use client";

import { useSyncExternalStore } from "react";

const never = () => () => undefined;

/**
 * False on the server and while React takes over the server's HTML, true from then on; a component that first appears later (a
 * dialog opened by a click) gets true at once. Anything that may be on the page when it loads and draws into `document.body`
 * waits for this: `typeof document` is already defined in the browser's first render, so testing that draws something the server
 * did not send, and React throws the server's page away and builds it again (error 418).
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
}
