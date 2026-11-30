import { connect as tlsConnect, type TLSSocket } from "node:tls";
import { X509Certificate } from "node:crypto";
import { contactHostProblem } from "@lampstand/shared";
import { assertOutboundHost, guardedLookup, OutboundBlockedError } from "../../net/outbound";
import { NodeRequestError, NODE_CONNECT_TIMEOUT_MS } from "../net/pinned";

/** The HTTPS port of a node: the certificate its frontend serves for a name (SNI). */
export const NODE_HTTPS_PORT = 443;

export interface ServedCertificate {
  /** SHA-256 of the leaf, "AA:BB:..." as Node reports it. */
  fingerprint256: string;
  serialNumber: string;
}

/** The leaf certificate of a PEM chain (the first certificate), as the fingerprint Node reports. */
export function leafFingerprint(fullchainPem: string): string {
  const first = fullchainPem.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/);
  if (!first) throw new Error("The stored certificate has no certificate in it.");
  return new X509Certificate(first[0]).fingerprint256.toUpperCase();
}

/**
 * The certificate a node serves for `servername`, from the TLS handshake alone: no HTTP and no credentials are sent. The
 * address goes through the outbound guard (guardedLookup judges the address really connected to), so a node name that
 * points somewhere the dashboard may not contact is refused.
 */
export async function servedCertificate(host: string, servername: string, port = NODE_HTTPS_PORT): Promise<ServedCertificate> {
  const bare = host.replace(/^\[|\]$/g, "");
  const problem = contactHostProblem(bare, { allowShortNames: true });
  if (problem) throw new OutboundBlockedError(problem);
  await assertOutboundHost(bare, { allowShortNames: true });

  return new Promise<ServedCertificate>((resolve, reject) => {
    const socket = tlsConnect({
      host: bare,
      port,
      servername,
      rejectUnauthorized: false,
      lookup: guardedLookup,
      timeout: NODE_CONNECT_TIMEOUT_MS,
    });
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      fn();
      socket.destroy();
    };
    socket.once("secureConnect", () => {
      finish(() => {
        const cert = (socket as TLSSocket).getPeerCertificate();
        if (!cert || !cert.fingerprint256) {
          reject(new NodeRequestError("The node presented no certificate."));
          return;
        }
        resolve({ fingerprint256: cert.fingerprint256.toUpperCase(), serialNumber: String(cert.serialNumber ?? "").toUpperCase() });
      });
    });
    socket.once("timeout", () => finish(() => reject(new NodeRequestError(`No answer from ${bare}:${port} within ${NODE_CONNECT_TIMEOUT_MS / 1000} seconds.`))));
    socket.once("error", (err) => finish(() => reject(err)));
  });
}
