import type { LbCertMethod } from "@lampstand/shared";

/**
 * Where the HTTP-01 answers go. The nodes answer the challenge themselves (docs/load-balancers.md, section 6.1): an
 * implementation writes the token to the map on every node, checks each node answers on its own address, and removes it.
 */
export interface HttpChallengePublisher {
  /** Make the key authorization answerable at /.well-known/acme-challenge/<token> on every node. */
  publish(token: string, keyAuthorization: string): Promise<void>;
  /** Throws unless every node answers the token with the key authorization for this name (its own address, the name as Host). */
  verify(name: string, token: string, keyAuthorization: string): Promise<void>;
  /** Stop answering the token. Called for every token published, also after a failure. */
  remove(token: string): Promise<void>;
}

/** Reads the TXT values a zone's authoritative name servers return for a host (not a cache or a public resolver). */
export interface AuthoritativeTxtResolver {
  txtValues(zone: string, host: string): Promise<string[]>;
}

/** The ACME account key, kept encrypted in the settings table by the Nest service. */
export interface AcmeAccountKeyStore {
  /** The PEM private key, or null when none has been generated yet. */
  load(): Promise<string | null>;
  save(privateKeyPem: string): Promise<void>;
}

export type AcmeMethod = LbCertMethod;

export interface IssuedCertificate {
  names: string[];
  method: AcmeMethod;
  /** Leaf first, then the intermediates. */
  fullchainPem: string;
  privateKeyPem: string;
  notBefore: Date;
  notAfter: Date;
  /** Clean-up problems after a successful issue (a temporary TXT record that could not be removed). Empty when none. */
  warnings: string[];
}
