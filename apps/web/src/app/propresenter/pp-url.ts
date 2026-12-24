/** A proxied ProPresenter address for one computer. Always names it: the API refuses to guess when there are several. */
export function ppUrl(machineId: string, path: string): string {
  return `/api/propresenter/${path}${path.includes("?") ? "&" : "?"}propresenter=${encodeURIComponent(machineId)}`;
}
