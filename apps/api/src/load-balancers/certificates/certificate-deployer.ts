import { Inject, Injectable } from "@nestjs/common";
import { DataplaneError } from "../dataplane/errors";
import { DataplaneFactory } from "../dataplane/dataplane.factory";
import type { ClusterLease } from "../shared/cluster-lease";
import type { LbCertificate } from "@lampstand/shared";
import { leafFingerprint, servedCertificate, type ServedCertificate } from "./served-certificate";
import { nodeHost, type CertNode, type CertNodeClient, type NodeClientSource } from "./node-clients";
import { storageNameFor } from "./certificate-rules";

export type NodeCertState = LbCertificate["nodes"][number];

/**
 * The stored certificate as the deployment needs it: its row id, its names, the PEM chain (leaf first) and the private key.
 * A node takes one file: the chain, then the key (docs/load-balancers-trial.md, g).
 */
export interface DeployableCertificate {
  id: string;
  names: string[];
  fullchainPem: string;
  privateKeyPem: string;
}

/** The file a node stores: the chain, then the key. */
export function nodeFilePem(cert: Pick<DeployableCertificate, "fullchainPem" | "privateKeyPem">): string {
  return `${cert.fullchainPem.trim()}\n${cert.privateKeyPem.trim()}\n`;
}

/** The name the served-certificate check asks for: the first name that is not a wildcard (a wildcard gets "probe" in place of "*"). */
export function servernameFor(names: string[]): string {
  const plain = names.find((n) => !n.startsWith("*."));
  return plain ?? names[0]!.replace(/^\*\./, "probe.");
}

function describe(err: unknown): string {
  if (err instanceof DataplaneError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

/**
 * Puts a certificate on every node and checks what each node serves (docs/load-balancers.md, 6.3 and 6.4).
 *
 * - A node that already holds the file gets it replaced: that is live, no reload (docs/load-balancers-trial.md, g).
 * - A new file is created under the row's deterministic name, and the node is reloaded so the file is served. The name the
 *   node returns is kept in `nodes[].storageName`, so a later renewal replaces the same file.
 * - Writing needs the cluster lease (the caller holds it); checking does not.
 */
@Injectable()
export class CertificateDeployer {
  /** `serve` asks a node which certificate it presents for a name; tests pass a fake, production uses the TLS probe. */
  constructor(
    @Inject(DataplaneFactory) private readonly clients: NodeClientSource,
    private readonly serve: (host: string, servername: string) => Promise<ServedCertificate> = (host, servername) => servedCertificate(host, servername),
  ) {}

  /** Stores the certificate on each node, then checks what each node serves. A node that fails keeps its error. */
  async deploy(nodes: CertNode[], cert: DeployableCertificate, previous: NodeCertState[], lease: ClusterLease): Promise<NodeCertState[]> {
    const out: NodeCertState[] = [];
    for (const node of nodes) {
      const prior = previous.find((p) => p.nodeId === node.id)?.storageName ?? null;
      const checkedAt = new Date().toISOString();
      if (!lease.held()) {
        out.push({ nodeId: node.id, deployed: false, serving: null, error: "The cluster lease was lost, so this node was not changed. The daily check deploys it.", checkedAt, storageName: prior });
        continue;
      }
      try {
        const client = await this.clients.forNode(node.id);
        const storageName = await this.store(client, cert, prior);
        out.push({ nodeId: node.id, deployed: true, serving: null, error: null, checkedAt, storageName });
      } catch (err) {
        out.push({ nodeId: node.id, deployed: false, serving: null, error: describe(err), checkedAt, storageName: prior });
      }
    }
    return this.checkAll(nodes, cert, out);
  }

  /** Writes the file on one node. Returns the name the node uses for it. */
  private async store(client: CertNodeClient, cert: DeployableCertificate, prior: string | null): Promise<string> {
    if (prior) {
      try {
        await client.replaceCertificate(prior, nodeFilePem(cert));
        return prior;
      } catch (err) {
        if (!(err instanceof DataplaneError && err.status === 404)) throw err;
        // The node lost the file (or never had it under that name): create it below.
      }
    }
    const requested = storageNameFor(cert.id);
    let stored = requested;
    try {
      stored = (await client.createCertificate(requested, nodeFilePem(cert))).storage_name;
    } catch (err) {
      // 409: the file is there already, from an earlier try whose reload did not finish. Replace it.
      if (!(err instanceof DataplaneError && err.status === 409)) throw err;
      await client.replaceCertificate(requested, nodeFilePem(cert));
    }
    // A new file is served only after a reload (docs/load-balancers-trial.md, g).
    await client.reload();
    return stored;
  }

  /** Checks what each node serves for the certificate's name, in the state the caller keeps. Nodes that hold nothing are skipped. */
  async checkAll(nodes: CertNode[], cert: DeployableCertificate, states: NodeCertState[]): Promise<NodeCertState[]> {
    const sni = servernameFor(cert.names);
    const expected = leafFingerprint(cert.fullchainPem);
    const out: NodeCertState[] = [];
    for (const node of nodes) {
      const state = states.find((s) => s.nodeId === node.id) ?? { nodeId: node.id, deployed: false, serving: null, error: null, checkedAt: new Date().toISOString(), storageName: null };
      if (!state.deployed) {
        out.push(await this.rescue(node, sni, expected, cert, state));
        continue;
      }
      out.push(await this.checkOne(node, sni, expected, state));
    }
    return out;
  }

  /**
   * A node marked as not holding the certificate may hold and serve it all the same (a reload the node did not report in time
   * marked it so, 2026-12-02). What the node serves decides: when it presents this certificate it is deployed, and the stored
   * file name is looked up so a renewal replaces the same file. Otherwise the state stays as it was.
   */
  private async rescue(node: CertNode, sni: string, expected: string, cert: DeployableCertificate, state: NodeCertState): Promise<NodeCertState> {
    const checkedAt = new Date().toISOString();
    try {
      const served = await this.serve(nodeHost(node.apiUrl), sni);
      if (served.fingerprint256 !== expected) return { ...state, serving: null, checkedAt };
    } catch {
      return { ...state, serving: null, checkedAt };
    }
    let storageName = state.storageName;
    if (!storageName) {
      const requested = storageNameFor(cert.id);
      try {
        const files = await (await this.clients.forNode(node.id)).listCertificates();
        storageName = files.find((f) => f.storage_name === requested)?.storage_name ?? requested;
      } catch {
        storageName = requested;
      }
    }
    return { ...state, deployed: true, serving: true, error: null, checkedAt, storageName };
  }

  private async checkOne(node: CertNode, sni: string, expected: string, state: NodeCertState): Promise<NodeCertState> {
    const checkedAt = new Date().toISOString();
    try {
      const served = await this.serve(nodeHost(node.apiUrl), sni);
      const serving = served.fingerprint256 === expected;
      return { ...state, serving, error: serving ? null : `${node.name} serves another certificate for ${sni}.`, checkedAt };
    } catch (err) {
      return { ...state, serving: null, error: `${node.name} could not be checked: ${describe(err)}`, checkedAt };
    }
  }

  /**
   * Removes the file from each node (the cluster lease is held by the caller). A node whose file is already gone counts as
   * done. Returns the nodes that still hold the file, with the reason.
   */
  async remove(nodes: CertNode[], certId: string, previous: NodeCertState[], lease: ClusterLease): Promise<{ nodeId: string; name: string; message: string }[]> {
    const failed: { nodeId: string; name: string; message: string }[] = [];
    for (const node of nodes) {
      const name = previous.find((p) => p.nodeId === node.id)?.storageName ?? storageNameFor(certId);
      if (!lease.held()) {
        failed.push({ nodeId: node.id, name, message: "The cluster lease was lost before this node was changed." });
        continue;
      }
      try {
        const client = await this.clients.forNode(node.id);
        await client.deleteCertificate(name);
      } catch (err) {
        if (err instanceof DataplaneError && err.status === 404) continue;
        failed.push({ nodeId: node.id, name, message: describe(err) });
      }
    }
    return failed;
  }
}
