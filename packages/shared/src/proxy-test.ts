import type { ClientIpMode } from "./client-ip";

/**
 * The "Test proxy settings" button (Admin > Settings > Authentication): tries the two values in the form, saved or not,
 * on the admin's own request. The browser asks twice. The second time it sends a made-up `X-Forwarded-For`, as someone
 * hiding their address would, which shows what no single request can: whether the proxy adds to the header or replaces it,
 * and whether a made-up address would be believed. The API answers what it saw (`ProxyTestReading`); the verdict is here.
 */

/** The made-up address (TEST-NET-1, RFC 5737: never a real person's). */
export const PROXY_TEST_FORGED_ADDRESS = "192.0.2.123";

export interface ProxyTestReading {
  /** Why the list cannot be used, or null. The rest is empty when it is set. */
  problem: string | null;
  mode: ClientIpMode;
  /** How many addresses or subnets are trusted. */
  proxies: number;
  /** The list is blank in the form, so `TRUSTED_PROXIES` in `.env` is used. */
  fromEnv: boolean;
  /** `TRUSTED_PROXIES` in `.env` names proxies: Caddy drops the forwarded addresses of any other sender. */
  envRestricts: boolean;
  /** The forwarded addresses, leftmost first; the last one is what connected to the site. */
  chain: { address: string; trusted: boolean }[];
  /** The address the site would record. */
  address: string | null;
}

export interface ProxyTestVerdict {
  result: "ok" | "warn" | "fail";
  title: string;
  detail: string;
}

/** `plain` is the ordinary request, `forged` the one with the made-up address (null when it did not get an answer). */
export function judgeProxyTest(plain: ProxyTestReading, forged: ProxyTestReading | null): ProxyTestVerdict {
  const fail = (title: string, detail: string): ProxyTestVerdict => ({ result: "fail", title, detail });
  if (plain.problem) return fail("The list of trusted proxies cannot be used", plain.problem);
  if (plain.mode === "any") {
    return fail(
      "These settings trust everyone",
      "No proxy is listed and strict mode is off, so the site believes any address a request claims. Enter your load balancer's address, or turn on strict mode with an empty list if nothing sits in front of this site.",
    );
  }
  const connected = plain.chain.at(-1);
  if (!connected || !plain.address) {
    return fail("The request carried no address to check", "Open the site at its usual address and test again.");
  }
  const others = plain.chain.slice(0, -1);
  const env = plain.envRestricts
    ? " TRUSTED_PROXIES in .env also limits which proxies can pass an address on: make sure it names the same ones, or remove it."
    : "";

  if (!connected.trusted) {
    if (others.length > 0) {
      return fail(
        `${connected.address} is not in the list`,
        `It connected to this site and passed on another address, so it is probably your load balancer. Add it to Trusted proxies. With the settings as they are, everyone who comes through it is recorded as ${connected.address}.`,
      );
    }
    if (plain.proxies > 0) {
      return {
        result: "warn",
        title: "This request did not come through a listed proxy",
        detail: `${connected.address} connected to this site directly. If that is your own device, open the site through the load balancer and test again. If it is the load balancer, add it to Trusted proxies and set it to send X-Forwarded-For.${env}`,
      };
    }
  } else if (others.length === 0) {
    return fail(
      `${connected.address} did not pass on your address`,
      `It is in the list, but it sent no X-Forwarded-For, so everyone who comes through it is recorded as ${connected.address}. Set the load balancer to send that header (HAProxy: "option forwardfor"). If ${connected.address} is your own device, take it off the list.${env}`,
    );
  } else if (others.every((h) => h.trusted)) {
    return fail(
      "The list is too wide",
      `It covers every address this request came through, your own device's included, so people at those addresses could choose the address recorded for them. List only the load balancer (${connected.address}), not the whole network.`,
    );
  }

  if (forged?.address === PROXY_TEST_FORGED_ADDRESS) {
    return plain.mode === "standard"
      ? fail(
          "A made-up address would be believed",
          "The test sent a made-up address and these settings recorded it, because your proxy adds to the forwarded header instead of replacing it. Turn on strict proxy mode and test again.",
        )
      : fail(
          "Your proxy lets a made-up address through",
          `The test sent a made-up address and ${connected.address} passed it on without adding the real one. Set the load balancer to always add or replace X-Forwarded-For (HAProxy: "option forwardfor" without "if-none").`,
        );
  }

  if (plain.mode === "strict" && connected.trusted && plain.chain[0]!.address !== plain.address) {
    return {
      result: "warn",
      title: `The site would record ${plain.address}`,
      detail: `There is another address before it (${plain.chain[0]!.address}). If ${plain.address} is your own address, the settings are right. If it is a second proxy, add it to Trusted proxies and test again.`,
    };
  }

  const check = "Check that this is your own address: your device's on the local network, or your internet address from outside.";
  if (!forged || forged.problem) {
    return {
      result: "warn",
      title: `The site would record ${plain.address}`,
      detail: `${check} The second half of the test, which sends a made-up address, got no answer, so it is not known whether one would be believed.`,
    };
  }
  return {
    result: "ok",
    title: `The site would record ${plain.address}`,
    detail: `${check} The test also sent a made-up address, and it was ignored.`,
  };
}
