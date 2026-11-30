import { DataplaneError } from "../dataplane/errors";
import { LB_ACME_MAP, LB_CHALLENGE_PREFIX } from "../shared/node-layout";
import { outboundFetch } from "../../net/outbound";
import { AcmeIssueError } from "../acme/issuer";
import type { HttpChallengePublisher } from "../acme/types";
import { nodeHost, type CertNode, type CertNodeClient, type NodeClientSource } from "./node-clients";

/** Fetches a URL for the HTTP-01 check. Tests pass a fake; production is the outbound-guarded fetch. */
export type ChallengeFetch = (url: string, host: string) => Promise<{ status: number; body: string }>;

export const defaultChallengeFetch: ChallengeFetch = async (url, host) => {
  const res = await outboundFetch(url, { headers: { host }, maxRedirects: 0 });
  return { status: res.status, body: await res.text() };
};

/** Shown when a node is missing the map or the rule that answers the challenge (docs/load-balancers.md, 4.1). */
export const ROUTING_FIRST = "Apply the cluster's routing first: the HTTP-01 answer map or its rule is missing";

function hasChallengeRule(rules: { type?: string; cond_test?: unknown }[]): boolean {
  return rules.some((r) => r.type === "return" && String(r.cond_test ?? "").includes(LB_CHALLENGE_PREFIX));
}

/**
 * Whether the frontend that binds port 80 holds the challenge rule. It is found by its bind, not by name: the routing
 * apply adds its rules to a frontend the node already has and creates its own only when none binds the port.
 */
async function port80HasChallengeRule(client: CertNodeClient): Promise<boolean> {
  for (const frontend of await client.frontends()) {
    const binds = await client.binds(frontend.name);
    if (!binds.some((b) => Number(b.port) === 80)) continue;
    if (hasChallengeRule(await client.httpRequestRules(frontend.name))) return true;
  }
  return false;
}

/**
 * Answers HTTP-01 challenges for one cluster (docs/load-balancers.md, 6.1): the token goes into the runtime map on EVERY
 * node, each node is checked on its own address with the name as Host, and the entries are removed afterwards. The nodes
 * answer the challenge themselves. The caller holds the cluster lease for the whole issue, so no reload can drop an entry
 * (docs/load-balancers-trial.md, e). Built per issue: it reads the readiness of the nodes once.
 */
export class NodeChallengePublisher implements HttpChallengePublisher {
  private ready: Promise<void> | null = null;

  constructor(
    private readonly nodes: CertNode[],
    private readonly clients: NodeClientSource,
    private readonly fetchChallenge: ChallengeFetch = defaultChallengeFetch,
  ) {}

  /** Every node must hold the map and the rule the routing apply puts there. */
  private checkReady(): Promise<void> {
    this.ready ??= (async () => {
      if (this.nodes.length === 0) throw new AcmeIssueError("This cluster has no nodes to answer the HTTP-01 challenge.");
      for (const node of this.nodes) {
        const client = await this.clients.forNode(node.id);
        const maps = await client.listRuntimeMaps();
        if (!maps.some((m) => m.storage_name === LB_ACME_MAP) || !(await port80HasChallengeRule(client))) {
          throw new AcmeIssueError(`${ROUTING_FIRST} on ${node.name}.`);
        }
      }
    })();
    return this.ready;
  }

  async publish(token: string, keyAuthorization: string): Promise<void> {
    await this.checkReady();
    for (const node of this.nodes) {
      const client: CertNodeClient = await this.clients.forNode(node.id);
      try {
        await client.addRuntimeMapEntry(LB_ACME_MAP, token, keyAuthorization);
      } catch (err) {
        // 409: the key is there already (an earlier try that did not finish); replace it with this one.
        if (!(err instanceof DataplaneError && err.status === 409)) throw new AcmeIssueError(`${node.name}: ${(err as Error).message}`);
        await client.putRuntimeMapEntry(LB_ACME_MAP, token, keyAuthorization);
      }
    }
  }

  /** Asks each node on its own address, with the name as Host. Throws for the first node that does not answer the value. */
  async verify(name: string, token: string, keyAuthorization: string): Promise<void> {
    for (const node of this.nodes) {
      const url = `http://${nodeHost(node.apiUrl)}${LB_CHALLENGE_PREFIX}${token}`;
      let answer: { status: number; body: string };
      try {
        answer = await this.fetchChallenge(url, name);
      } catch (err) {
        throw new AcmeIssueError(`${node.name} did not answer the HTTP-01 check for ${name}: ${(err as Error).message}`);
      }
      if (answer.status !== 200 || answer.body !== keyAuthorization) {
        throw new AcmeIssueError(`${node.name} does not answer the HTTP-01 check for ${name} (HTTP ${answer.status}).`);
      }
    }
  }

  /** Removes the token from every node. An entry that is not there is fine; any other failure is reported after all nodes. */
  async remove(token: string): Promise<void> {
    const failed: string[] = [];
    for (const node of this.nodes) {
      try {
        const client = await this.clients.forNode(node.id);
        await client.deleteRuntimeMapEntry(LB_ACME_MAP, token);
      } catch (err) {
        if (err instanceof DataplaneError && err.status === 404) continue;
        failed.push(`${node.name}: ${(err as Error).message}`);
      }
    }
    if (failed.length > 0) throw new Error(failed.join("; "));
  }
}
