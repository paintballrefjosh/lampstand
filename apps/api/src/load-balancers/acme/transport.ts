import { Agent as HttpAgent } from "node:http";
import { Agent as HttpsAgent } from "node:https";
import * as acme from "acme-client";
import { contactUrlProblem } from "@lampstand/shared";
import { guardedLookup, OutboundBlockedError } from "../../net/outbound";

/**
 * acme-client sends every request through ONE shared axios instance (`acme.axios`), with its own agents and no hook for
 * a per-request agent. So the outbound guard is installed on that instance, once per process:
 *
 *  - every socket is created by an agent whose `lookup` is `guardedLookup`, so a name is judged on the address the
 *    connection really uses (the same rule as `outboundFetch`), redirects included;
 *  - a request whose URL the shared host rules refuse (an IP literal such as the metadata address, which no lookup sees)
 *    is refused before it is sent. The directory answers with URLs (nonce, order, ...); those go through here too;
 *  - no proxy from the environment (`HTTPS_PROXY` would move the connection out of the agent's reach), and no redirects,
 *    which the ACME protocol does not use.
 *
 * Only axios is touched; acme-client's own retry logic is unchanged.
 */
let installed = false;

/** Why an ACME request URL may not be sent, or null. Same host rules as the settings that name a custom directory. */
export function acmeUrlProblem(url: string): string | null {
  return contactUrlProblem(url, { allowShortNames: true });
}

export function guardAcmeTransport(): void {
  if (installed) return;
  installed = true;
  const ax = acme.axios;
  ax.defaults.proxy = false;
  ax.defaults.maxRedirects = 0;
  ax.defaults.httpAgent = new HttpAgent({ lookup: guardedLookup, keepAlive: false });
  ax.defaults.httpsAgent = new HttpsAgent({ lookup: guardedLookup, keepAlive: false });
  ax.interceptors.request.use((config) => {
    const problem = acmeUrlProblem(config.url ?? "");
    if (problem) throw new OutboundBlockedError(problem);
    return config;
  });
}
