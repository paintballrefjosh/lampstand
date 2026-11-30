"use client";

import { useCallback, useState } from "react";
import type { LbBackend, LbCertificate, LbCluster, LbEndpoint } from "@lampstand/shared";
import { usePoll } from "@/lib/use-poll";
import { lbCall } from "./lb-client";
import { lbError } from "./lb-ui";
import { BackendsPanel } from "./backends-panel";
import { EndpointsPanel } from "./endpoints-panel";
import { ApplyPanel } from "./apply-panel";

/**
 * The routing page of one cluster: backends, endpoints, then review and apply. Lists refresh every 30 s while the tab is
 * visible (usePoll) and after each change. `version` moves only when the saved configuration is edited by a person, so a
 * reviewed plan is dropped then and not on every refresh.
 */
export function RoutingClient({ clusterId, canChange, canOperate }: { clusterId: string; canChange: boolean; canOperate: boolean }) {
  const [backends, setBackends] = useState<LbBackend[]>([]);
  const [endpoints, setEndpoints] = useState<LbEndpoint[]>([]);
  const [certificates, setCertificates] = useState<LbCertificate[]>([]);
  const [nodeNames, setNodeNames] = useState<Record<string, string>>({});
  const [loadError, setLoadError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  const load = useCallback(async () => {
    const [b, e, c, cl] = await Promise.all([
      lbCall<LbBackend[]>("GET", `clusters/${clusterId}/backends`),
      lbCall<LbEndpoint[]>("GET", `clusters/${clusterId}/endpoints`),
      lbCall<LbCertificate[]>("GET", `clusters/${clusterId}/certificates`),
      lbCall<LbCluster>("GET", `clusters/${clusterId}`),
    ]);
    const failed = [b, e, c, cl].find((r) => !r.ok);
    if (failed && !failed.ok) {
      setLoadError(failed.message);
      return;
    }
    setLoadError(null);
    if (b.ok) setBackends(b.data);
    if (e.ok) setEndpoints(e.data);
    if (c.ok) setCertificates(c.data);
    if (cl.ok) setNodeNames(Object.fromEntries(cl.data.nodes.map((n) => [n.id, n.name])));
  }, [clusterId]);

  usePoll(load, 30_000);

  const changed = useCallback(() => {
    setVersion((v) => v + 1);
    void load();
  }, [load]);

  return (
    <div className="space-y-10">
      {loadError ? (
        <p role="alert" className={lbError}>
          {loadError}
        </p>
      ) : null}
      <BackendsPanel clusterId={clusterId} backends={backends} canChange={canChange} canOperate={canOperate} onChanged={changed} />
      <EndpointsPanel clusterId={clusterId} endpoints={endpoints} backends={backends} certificates={certificates} canChange={canChange} onChanged={changed} />
      <ApplyPanel clusterId={clusterId} nodeNames={nodeNames} canChange={canChange} version={version} onApplied={() => void load()} />
    </div>
  );
}
