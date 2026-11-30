import * as acme from "acme-client";

export type AcmeOrder = acme.Order;
export type AcmeAuthorization = acme.Authorization;
export type AcmeChallenge = AcmeAuthorization["challenges"][number];

/**
 * The part of the RFC 8555 client the issuer uses. `acmeProtocol` is the real acme-client; a test puts a fake here to
 * drive the issuer's order, challenge and clean-up paths without a server.
 */
export interface AcmeProtocol {
  /** Registers (or finds) the account; `contact` is ["mailto:..."] or []. */
  createAccount(contact: string[]): Promise<void>;
  /** A new private key and its certificate signing request for these names. */
  createCsr(names: string[]): Promise<{ privateKeyPem: string; csr: Buffer }>;
  createOrder(names: string[]): Promise<AcmeOrder>;
  authorizations(order: AcmeOrder): Promise<AcmeAuthorization[]>;
  keyAuthorization(challenge: AcmeChallenge): Promise<string>;
  completeChallenge(challenge: AcmeChallenge): Promise<void>;
  /** Waits until the challenge is valid; throws with the authority's reason when it is not. */
  challengeValid(challenge: AcmeChallenge): Promise<void>;
  orderValid(order: AcmeOrder): Promise<void>;
  /** Returns the finalized order: the one that names the certificate. The old object does not (acme-client returns a new one). */
  finalize(order: AcmeOrder, csr: Buffer): Promise<AcmeOrder>;
  /** The PEM chain, leaf first. */
  certificate(order: AcmeOrder): Promise<string>;
}

/** A new ECDSA P-256 key for the ACME account, PEM. */
export async function generateAccountKey(): Promise<string> {
  return (await acme.crypto.createPrivateEcdsaKey()).toString("utf8");
}

/** The real protocol against one directory, with the account key given as PEM. */
export function acmeProtocol(directoryUrl: string, accountKeyPem: string): AcmeProtocol {
  const client = new acme.Client({ directoryUrl, accountKey: accountKeyPem });
  return {
    async createAccount(contact) {
      await client.createAccount({ termsOfServiceAgreed: true, contact });
    },
    async createCsr(names) {
      const [key, csr] = await acme.crypto.createCsr({ commonName: names[0], altNames: names });
      return { privateKeyPem: key.toString("utf8"), csr };
    },
    createOrder: (names) => client.createOrder({ identifiers: names.map((value) => ({ type: "dns", value })) }),
    authorizations: (order) => client.getAuthorizations(order),
    keyAuthorization: (challenge) => client.getChallengeKeyAuthorization(challenge),
    async completeChallenge(challenge) {
      await client.completeChallenge(challenge);
    },
    async challengeValid(challenge) {
      await client.waitForValidStatus(challenge);
    },
    async orderValid(order) {
      await client.waitForValidStatus(order);
    },
    finalize: (order, csr) => client.finalizeOrder(order, csr),
    certificate: (order) => client.getCertificate(order),
  };
}
