import type { DataplaneClient } from "../dataplane/dataplane-client";

/**
 * The part of a node's Data Plane client the certificate code uses. `DataplaneClient` satisfies it; tests pass fakes with
 * the same methods, so the deployment and challenge code is checked without a node.
 */
export type CertNodeClient = Pick<
  DataplaneClient,
  | "nodeId"
  | "listRuntimeMaps"
  | "frontends"
  | "binds"
  | "httpRequestRules"
  | "addRuntimeMapEntry"
  | "putRuntimeMapEntry"
  | "deleteRuntimeMapEntry"
  | "createCertificate"
  | "listCertificates"
  | "replaceCertificate"
  | "deleteCertificate"
  | "reload"
>;

/** Gives the client of a node by id (the factory in production). */
export interface NodeClientSource {
  forNode(nodeId: string): Promise<CertNodeClient>;
}

/** A node as the certificate code needs it: its id, its name for messages, and the address of its Data Plane API. */
export interface CertNode {
  id: string;
  name: string;
  apiUrl: string;
}

/** The node's own address (the host of its API URL), for the connections that go to port 80 or 443. */
export function nodeHost(apiUrl: string): string {
  return new URL(apiUrl).hostname;
}
