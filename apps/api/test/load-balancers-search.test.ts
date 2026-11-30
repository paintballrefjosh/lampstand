import { describe, expect, it } from "vitest";
import { LB_KINDS, searchDocId, type SearchKind } from "../src/search/search-types";
import { SEARCH_KINDS } from "../src/search/search.controller";
import { lbBackendDoc, lbClusterDoc, lbEndpointDoc } from "../src/load-balancers/search/lb-search-docs";

/** Load balancer search documents (docs/load-balancers.md, phase 4): what is indexed, where it links, and what never is. */

const CLUSTER_ID = "11111111-2222-4333-8444-666666666666";
const BACKEND_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const ENDPOINT_ID = "ffffffff-0000-4111-8222-333333333333";
const when = new Date("2026-11-30T10:00:00Z");

describe("load balancer search documents", () => {
  it("indexes a cluster by name, addresses and notes, linking to its page", () => {
    const doc = lbClusterDoc({ id: CLUSTER_ID, name: "Front door", virtualIp: "10.0.0.100", publicAddress: "203.0.113.10", notes: "two nodes", updatedAt: when });
    expect(doc).toMatchObject({
      id: searchDocId("lb_cluster", CLUSTER_ID),
      kind: "lb_cluster",
      resourceId: CLUSTER_ID,
      title: "Front door",
      url: `/load-balancers/${CLUSTER_ID}`,
      updatedAt: when.toISOString(),
    });
    expect(doc.body).toBe("10.0.0.100 · 203.0.113.10 · two nodes");
  });

  it("indexes a backend by its servers (names and addresses) under its cluster", () => {
    const doc = lbBackendDoc({
      id: BACKEND_ID,
      clusterId: CLUSTER_ID,
      clusterName: "Front door",
      name: "web_default",
      servers: [{ name: "web1", address: "10.0.0.31", port: 8080, weight: 1, backup: false }],
      updatedAt: when,
    });
    expect(doc.title).toBe("web_default");
    expect(doc.body).toBe("Front door · web1 10.0.0.31:8080");
    expect(doc.url).toBe(`/load-balancers/${CLUSTER_ID}/routing`);
  });

  it("indexes an endpoint by its host and path, saying whether it is HTTPS", () => {
    const doc = lbEndpointDoc({
      id: ENDPOINT_ID,
      clusterId: CLUSTER_ID,
      clusterName: "Front door",
      domain: "app.example.org",
      pathPrefix: "/api",
      backendName: "web_default",
      https: true,
      updatedAt: when,
    });
    expect(doc.title).toBe("app.example.org/api");
    expect(doc.body).toBe("HTTPS · to web_default · Front door");
    expect(doc.extra).toMatchObject({ https: true, backend: "web_default" });
  });

  it("never carries node addresses, passwords, the API port or the ACME account", () => {
    const docs = [
      lbClusterDoc({ id: CLUSTER_ID, name: "Front door", virtualIp: "", publicAddress: "", notes: "", updatedAt: when }),
      lbBackendDoc({ id: BACKEND_ID, clusterId: CLUSTER_ID, clusterName: "Front door", name: "web", servers: [], updatedAt: when }),
      lbEndpointDoc({ id: ENDPOINT_ID, clusterId: CLUSTER_ID, clusterName: "Front door", domain: "a.example.org", pathPrefix: "", backendName: "web", https: false, updatedAt: when }),
    ];
    for (const d of docs) {
      const text = JSON.stringify(d);
      expect(text).not.toMatch(/5555|password|enc:v1|BEGIN|api_url|apiUrl/i);
    }
  });

  it("the three kinds are in the shared list, the endpoint's list, and the search kind list", () => {
    expect(LB_KINDS.sort()).toEqual(["lb_backend", "lb_cluster", "lb_endpoint"]);
    for (const k of LB_KINDS) expect(SEARCH_KINDS as SearchKind[]).toContain(k);
  });
});
