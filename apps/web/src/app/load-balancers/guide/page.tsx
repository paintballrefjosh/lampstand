import Link from "next/link";
import { ArrowLeft, BookOpen, TriangleAlert } from "lucide-react";
import { PageTitle } from "@/components/page-title";
import { CopyCommand } from "./copy-command";
import {
  BACKUP_BEFORE_FIRST_CHANGE,
  CHECK_SCRIPT,
  DPAPI_CERTIFICATE,
  DPAPI_CONFIG,
  DPAPI_INSTALL,
  DPAPI_RECOVER,
  DPAPI_VERSION,
  FAILOVER_TEST,
  HAPROXY_CONFIG,
  HAPROXY_INSTALL,
  HAPROXY_MASTER_SOCKET,
  KEEPALIVED_BACKUP,
  KEEPALIVED_INSTALL,
  KEEPALIVED_MASTER,
  KEEPALIVED_START,
  START_AND_TEST,
  STORAGE_AND_DEFAULT_CERT,
  UFW,
  UPGRADE_API,
} from "./commands";

export const metadata = { title: "Load balancer setup guide" };

/** The label every step carries: what was checked, and what has not been run on a real server. */
const NOT_REAL = "Not yet tested on a real server.";

/**
 * The manual setup of each HAProxy node (docs/load-balancers.md, section 3.1). The commands live in `commands.ts`; the
 * containers, the checks and the failover test are described in docs/load-balancers-trial.md.
 */
export default function LoadBalancerGuidePage() {
  return (
    <div className="mx-auto max-w-3xl space-y-8">
      <Link href="/load-balancers" className="inline-flex items-center gap-1 text-sm text-brand-600 hover:underline dark:text-brand-400">
        <ArrowLeft aria-hidden className="h-3.5 w-3.5" /> Load balancers
      </Link>
      <div className="space-y-3">
        <PageTitle icon={BookOpen}>Load balancer setup guide</PageTitle>
        <p className="text-sm text-slate-700 dark:text-slate-300">
          Set up each node once, by hand, before adding it in Lampstand. Steps 1 and 2 are done on every node, then steps 3 and 4. Copy each block into a shell on
          the node. Steps already done can be skipped, but keep the order: HAProxy is installed before the Data Plane API.
        </p>
        <div role="note" className="flex gap-3 rounded-md border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-100">
          <TriangleAlert aria-hidden className="mt-0.5 h-5 w-5 shrink-0 text-amber-700 dark:text-amber-300" />
          <div>
            <p className="font-semibold">{NOT_REAL}</p>
            <p className="mt-1">
              Every block was run in throwaway Ubuntu 26.04 containers, without systemd, and the failover test ran in containers on a private Docker network. Each step
              says what was checked. Nothing has been run on a real server or a real LAN yet. Read the output of each step before going on.
            </p>
          </div>
        </div>
      </div>

      <section aria-labelledby="before" className="space-y-2">
        <h2 id="before" className="text-lg font-semibold">
          Before you start
        </h2>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          <li>Two or more Ubuntu 26.04 servers with fixed addresses, and <code className="font-mono text-xs">sudo</code> access on each.</li>
          <li>One unused address on the same network for the virtual IP.</li>
          <li>The address or addresses Lampstand connects from.</li>
        </ul>
        <p className="text-sm text-slate-700 dark:text-slate-300">
          The commands use example addresses from the documentation range. Change them to yours: node 1 <code className="font-mono text-xs">192.0.2.11</code>, node 2{" "}
          <code className="font-mono text-xs">192.0.2.12</code>, virtual IP <code className="font-mono text-xs">192.0.2.10</code>, a Lampstand host{" "}
          <code className="font-mono text-xs">192.0.2.50</code>. Network interface <code className="font-mono text-xs">eth0</code> is also an example.
        </p>
      </section>

      <section aria-labelledby="step1" className="space-y-3">
        <h2 id="step1" className="text-lg font-semibold">
          1. Install HAProxy
        </h2>
        <p className="text-sm">HAProxy 3.2 or newer. Ubuntu 26.04 ships 3.2.25.</p>
        <CopyCommand label="Step 1: install HAProxy" command={HAPROXY_INSTALL} />
        <p className="text-sm text-slate-700 dark:text-slate-300">Status: checked in a container (apt install and the run directory).</p>
      </section>

      <section aria-labelledby="step2" className="space-y-4">
        <h2 id="step2" className="text-lg font-semibold">
          2. Install the HAProxy Data Plane API ({DPAPI_VERSION})
        </h2>

        <div className="space-y-2">
          <h3 className="text-base font-medium">2a. Download, check and install</h3>
          <p className="text-sm">
            The commands download the package and the release's own checksum file, and install only if the package's SHA-256 matches. For {DPAPI_VERSION} the expected
            value is <code className="break-all font-mono text-xs">bc53be970565567d195444f0d118d1d906a622b4890ada3a57148e6338690c25</code>. If the check says FAILED, nothing is installed:
            delete the file and download it again.
          </p>
          <CopyCommand label="Step 2a: download, check and install the Data Plane API" command={DPAPI_INSTALL} />
          <p className="text-sm text-slate-700 dark:text-slate-300">Status: checked in a container, with the download from GitHub.</p>
          <p className="text-sm">
            <span className="font-medium">If you ran dpkg before HAProxy was installed:</span> the package is left half-installed and apt refuses to install HAProxy. Recover with:
          </p>
          <CopyCommand label="Step 2a recovery: finish a wrong-order install" command={DPAPI_RECOVER} />
          <p className="text-sm text-slate-700 dark:text-slate-300">Status: checked in a container (dpkg first, then this recovery).</p>
        </div>

        <div className="space-y-2">
          <h3 className="text-base font-medium">2b. The API's TLS certificate</h3>
          <p className="text-sm">
            A self-signed certificate for this node. Plain HTTP is not served: the API answers it with an error. Lampstand pins the SHA-256 fingerprint printed by the last
            line, and you compare it there (step 6).
          </p>
          <CopyCommand label="Step 2b: the API's TLS certificate and its fingerprint" command={DPAPI_CERTIFICATE} />
          <p className="text-sm text-slate-700 dark:text-slate-300">Status: checked in a container. The fingerprint Lampstand reads from the TLS handshake matched the file.</p>
        </div>

        <div className="space-y-2">
          <h3 className="text-base font-medium">2c. The API password and the haproxy.cfg lines</h3>
          <p className="text-sm">
            The password is random and printed once: type it into Lampstand, then keep it somewhere safe. Only its hash goes into the file. The commands <span className="font-medium">add</span> two
            things to the existing <code className="font-mono text-xs">haproxy.cfg</code> (the original is copied to <code className="font-mono text-xs">haproxy.cfg.orig</code> first): <code className="font-mono text-xs">master-worker</code> in the
            global section, and a <code className="font-mono text-xs">userlist</code> named <code className="font-mono text-xs">dataplaneapi</code> with the user <code className="font-mono text-xs">admin</code>. Keep the rest of the
            file. The validation at the end must say the configuration is valid.
          </p>
          <CopyCommand label="Step 2c: the API password and haproxy.cfg" command={HAPROXY_CONFIG} />
          <p className="text-sm text-slate-700 dark:text-slate-300">Status: checked in a container (the hash works with the API's basic authentication).</p>
        </div>

        <div className="space-y-2">
          <h3 className="text-base font-medium">2d. The master socket</h3>
          <p className="text-sm">
            The Data Plane API talks to HAProxy through its master socket, at <code className="font-mono text-xs">/run/haproxy/master.sock</code>. Ubuntu's HAProxy unit
            passes <code className="font-mono text-xs">-S /run/haproxy-master.sock</code> by default. The last line of <code className="font-mono text-xs">/etc/default/haproxy</code> overrides it, and
            the unit reads that file. Do not add a second <code className="font-mono text-xs">-S</code> to the unit.
          </p>
          <CopyCommand label="Step 2d: the master socket in /etc/default/haproxy" command={HAPROXY_MASTER_SOCKET} />
          <p className="text-sm text-slate-700 dark:text-slate-300">Status: the socket path is checked in a container. {NOT_REAL} The systemd unit reading /etc/default/haproxy has not been run.</p>
        </div>

        <div className="space-y-2">
          <h3 className="text-base font-medium">2e. Storage folders and a default certificate</h3>
          <p className="text-sm">
            The API keeps maps, certificates and transactions in these folders. The HTTPS bind needs at least one certificate in <code className="font-mono text-xs">/etc/haproxy/ssl</code>, so
            the command creates a default one. Lampstand adds the real certificates there.
          </p>
          <CopyCommand label="Step 2e: storage folders and the default certificate" command={STORAGE_AND_DEFAULT_CERT} />
          <p className="text-sm text-slate-700 dark:text-slate-300">Status: checked in a container.</p>
        </div>

        <div className="space-y-2">
          <h3 className="text-base font-medium">2f. The Data Plane API configuration</h3>
          <p className="text-sm">
            This replaces the package's default file. It is HTTPS only, on port 5555. The API runs as root, as the packaged unit runs it. Running it as another user has not been
            tested.
          </p>
          <CopyCommand label="Step 2f: /etc/dataplaneapi/dataplaneapi.yml" command={DPAPI_CONFIG} />
          <p className="text-sm text-slate-700 dark:text-slate-300">Status: the same file was run in a container.</p>
        </div>

        <div className="space-y-2">
          <h3 className="text-base font-medium">2g. The health and failover check script</h3>
          <p className="text-sm">
            This script answers &quot;is HAProxy serving?&quot; by asking worker 1 through the master socket. The Data Plane API calls it for its health endpoint, and keepalived
            calls it before keeping the virtual IP. It exits 0 while HAProxy serves and non-zero when HAProxy is stopped or frozen.
          </p>
          <CopyCommand label="Step 2g: the check script" command={CHECK_SCRIPT} />
          <p className="text-sm text-slate-700 dark:text-slate-300">Status: checked in a container: 0 while HAProxy runs, non-zero after it stops.</p>
        </div>

        <div className="space-y-2">
          <h3 className="text-base font-medium">2h. Start both services and test the API</h3>
          <p className="text-sm">
            HAProxy is restarted first, then the API. The check script prints nothing itself, so its line prints OK or FAILED; do not continue past FAILED. curl asks for the API password; it is not shown. The version should read {DPAPI_VERSION}, the health should read
            up, and the last line is the fingerprint to compare in Lampstand. The commands use <code className="font-mono text-xs">$NODE_ADDR</code> from step 2b, so run
            them in the same shell session.
          </p>
          <CopyCommand label="Step 2h: start HAProxy and the Data Plane API, then test" command={START_AND_TEST} />
          <p className="text-sm text-slate-700 dark:text-slate-300">
            Status: the API, health and check were run in a container, with the processes started by hand. {NOT_REAL} The systemctl lines have not been run on a real server.
          </p>
        </div>
      </section>

      <section aria-labelledby="step3" className="space-y-3">
        <h2 id="step3" className="text-lg font-semibold">
          3. Firewall
        </h2>
        <ul className="list-disc space-y-1 pl-5 text-sm">
          <li>Data Plane API, port 5555: only from the Lampstand hosts.</li>
          <li>Ports 80 and 443: from the clients that need them, and from the internet for public sites and HTTP validation.</li>
          <li>VRRP (IP protocol 112): between the nodes.</li>
        </ul>
        <CopyCommand label="Step 3: firewall rules with ufw" command={UFW} />
        <p className="text-sm text-slate-700 dark:text-slate-300">
          Status: the rule syntax was checked with a ufw dry run in a container. {NOT_REAL} Keep SSH open before you enable ufw. If you use another firewall, open the same ports.
        </p>
      </section>

      <section aria-labelledby="step4" className="space-y-3">
        <h2 id="step4" className="text-lg font-semibold">
          4. Install keepalived (failover of the virtual IP)
        </h2>
        <CopyCommand label="Step 4: install keepalived" command={KEEPALIVED_INSTALL} />
        <p className="text-sm">
          On the <span className="font-medium">master</span> node (the one that should hold the virtual IP first) write this file. Replace the interface, the virtual IP and
          the password first; the password is the same on every node.
        </p>
        <CopyCommand label="Step 4: keepalived configuration on the MASTER node" command={KEEPALIVED_MASTER} />
        <p className="text-sm">
          On each <span className="font-medium">backup</span> node write this file: the same router ID, virtual router ID, password and virtual IP, a lower priority.
        </p>
        <CopyCommand label="Step 4: keepalived configuration on each BACKUP node" command={KEEPALIVED_BACKUP} />
        <p className="text-sm">Then start keepalived on every node and see which one holds the virtual IP:</p>
        <CopyCommand label="Step 4: start keepalived and see which node holds the virtual IP" command={KEEPALIVED_START} />
        <p className="text-sm text-slate-700 dark:text-slate-300">
          Status: both files pass <code className="font-mono text-xs">keepalived -t</code> in a container, and the check script they call was tested (step 2g). {NOT_REAL} The
          systemd service, VRRP across a real switch, and the virtual IP on a LAN have not been run.
        </p>
      </section>

      <section aria-labelledby="step5" className="space-y-3">
        <h2 id="step5" className="text-lg font-semibold">
          5. Failover test
        </h2>
        <p className="text-sm">
          Stop HAProxy on the master, watch the virtual IP move to a backup, then start it again. HAProxy is stopped, not the node: a frozen HAProxy (SIGSTOP) also
          moves the address, after about 11 seconds in the containers.
        </p>
        <CopyCommand label="Step 5: failover test" command={FAILOVER_TEST} />
        <p className="text-sm text-slate-700 dark:text-slate-300">
          Status: run in containers on a private Docker network with the check script above: the address moved after about 7 seconds when HAProxy stopped, came back after
          about 3 seconds when it started, and moved after about 11 seconds when frozen. {NOT_REAL}
        </p>
      </section>

      <section aria-labelledby="step6" className="space-y-2">
        <h2 id="step6" className="text-lg font-semibold">
          6. Add the cluster in Lampstand
        </h2>
        <p className="text-sm">
          Create the cluster with its virtual IP. Then add each node by its own address (not the virtual IP), with the user <code className="font-mono text-xs">admin</code> and the
          password from step 2c. Press &quot;Fetch certificate&quot;, compare the SHA-256 shown with the last line of step 2b, and tick that it matches before saving. The checks
          then run; fix anything they report.
        </p>
        <p className="text-sm text-slate-700 dark:text-slate-300">Status: {NOT_REAL}</p>
      </section>

      <section aria-labelledby="checks" className="space-y-3">
        <h2 id="checks" className="text-lg font-semibold">
          Checks when a node is added, and again daily
        </h2>
        <p className="text-sm">
          A failing node cannot be changed. The same checks run again before every change is applied. The check names are the ones shown on the node.
        </p>
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Node checks, scrolls sideways on small screens">
          <table className="w-full min-w-[32rem] border-collapse text-sm">
            <caption className="sr-only">What each node check tests and its result</caption>
            <thead>
              <tr className="border-b border-slate-300 text-left dark:border-slate-700">
                <th scope="col" className="py-2 pr-3 font-medium">
                  Check
                </th>
                <th scope="col" className="py-2 font-medium">
                  Result
                </th>
              </tr>
            </thead>
            <tbody>
              {CHECKS.map((c) => (
                <tr key={c.check} className="border-b border-slate-200 align-top dark:border-slate-800">
                  <td className="py-2 pr-3">{c.check}</td>
                  <td className="py-2">
                    <span className="font-medium">{c.result}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="troubleshoot" className="space-y-2">
        <h2 id="troubleshoot" className="text-lg font-semibold">
          If something does not work
        </h2>
        <ul className="list-disc space-y-2 pl-5 text-sm">
          <li>
            HAProxy will not start with &quot;cannot bind UNIX socket /run/haproxy/master.sock&quot;: the run directory is missing. Run the first line of step 1 again.
          </li>
          <li>
            The API answers 401 (unauthorized): the password typed in Lampstand does not match the hash in haproxy.cfg. Set a new password in step 2c, restart HAProxy, and
            enter the same password in Lampstand.
          </li>
          <li>
            The runtime socket check fails: test the master socket by hand with{" "}
            <code className="font-mono text-xs">printf &apos;@1 show info\n&apos; | sudo socat - UNIX-CONNECT:/run/haproxy/master.sock</code>. A plain{" "}
            <code className="font-mono text-xs">show info</code> is refused by the master; that is expected.
          </li>
          <li>
            A change that Lampstand applies fails on a node: HAProxy keeps running its last good configuration. The node shows as needing attention, and the next change
            resyncs it first.
          </li>
        </ul>
      </section>

      <section aria-labelledby="after-change" className="space-y-3">
        <h2 id="after-change" className="text-lg font-semibold">
          After the first change Lampstand makes
        </h2>
        <p className="text-sm">
          The Data Plane API rewrites <code className="font-mono text-xs">haproxy.cfg</code> in its own format the first time it changes anything. Comments above sections are
          lost, defaults become a named section, and hand edits are not kept in their form. Keep a copy of the files before the first change:
        </p>
        <CopyCommand label="Copy the files before the first change from Lampstand" command={BACKUP_BEFORE_FIRST_CHANGE} />
        <p className="text-sm text-slate-700 dark:text-slate-300">Status: the rewrite was observed in a container (the trial). {NOT_REAL}</p>
      </section>

      <section aria-labelledby="upgrade" className="space-y-3">
        <h2 id="upgrade" className="text-lg font-semibold">
          Upgrading
        </h2>
        <p className="text-sm">
          The Data Plane API has no automatic updates. Upgrade one node at a time, the standby first, and not while Lampstand is applying a change to that node. Check
          each node after the restart: its check shows the installed versions.
        </p>
        <CopyCommand label="Upgrade the Data Plane API on one node" command={UPGRADE_API} />
        <p className="text-sm text-slate-700 dark:text-slate-300">
          Status: {NOT_REAL} The upgrade path has not been run; only the 3.2.21 install was tested. For HAProxy, use Ubuntu&apos;s own 3.2 updates (apt), one node at a time.
        </p>
      </section>

      <p className="text-sm">
        <Link href="/load-balancers" className="text-brand-600 underline dark:text-brand-400">
          Back to load balancers
        </Link>
      </p>
    </div>
  );
}

const CHECKS: { check: string; result: string }[] = [
  { check: "Connection: the node cannot be reached", result: "Failed." },
  { check: "Certificate: the TLS certificate is not the one pinned", result: "Failed. Compare it again in step 6." },
  { check: "Credentials: the user name or password is refused (401 or 403)", result: "Failed." },
  { check: "HAProxy version: older than 3.2", result: "Failed, with the version found." },
  { check: "HAProxy version: newer than the newest tested series (3.2)", result: "Warning. It works, but it is not tested." },
  { check: "Data Plane API: missing, older than 3.2, or not answering", result: "Failed, with the version needed." },
  { check: "Data Plane API: newer than the newest tested series (3.4)", result: "Warning. It works, but it is not tested." },
  { check: "Runtime socket: HAProxy does not answer through the master socket", result: "Failed." },
  { check: "Certificate and map storage: the folders in step 2e are not usable", result: "Failed, naming the setting (maps_dir or ssl_certs_dir)." },
  { check: "Versions across the cluster: the nodes run different versions", result: "Warning." },
  { check: "Reload: the last configuration reload failed", result: "Warning. The next change resyncs this node first." },
];
