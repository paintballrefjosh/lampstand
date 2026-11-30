import { Network } from "lucide-react";
import { redirect } from "next/navigation";
import { LB_ACME_DIRECTORIES, PERMISSIONS, type LbSettings } from "@lampstand/shared";
import { auth } from "@/lib/auth";
import { apiJson } from "@/lib/api";
import { viewerPermissions } from "@/lib/load-module-settings";
import { ModuleSettingsPage, SettingsSection } from "@/components/module-settings";
import { LbSettingsForm } from "./lb-settings-form";

export const dynamic = "force-dynamic";

/**
 * Load balancer settings (docs/load-balancers.md, section 6): the ACME account and the Cloudflare token used for DNS
 * validation. Admin only; the token is never sent back (the page gets "[saved]" or "").
 */
export default async function LoadBalancerSettingsPage() {
  const session = await auth();
  if (!session?.user) redirect("/signin");
  const perms = await viewerPermissions();
  const canChange = perms.has(PERMISSIONS.LOADBALANCERS_ADMIN);
  const settings = canChange ? await apiJson<LbSettings>("/api/v1/load-balancers/settings").catch(() => null) : null;
  return (
    <ModuleSettingsPage
      back={{ href: "/load-balancers", label: "Load balancers" }}
      title="Load balancer settings"
      icon={Network}
    >
      <SettingsSection
        id="lb-acme"
        title="Certificates (ACME)"
        description="The account that issues certificates, and the Cloudflare token for DNS validation."
      >
        {settings ? (
          <LbSettingsForm initial={settings} />
        ) : (
          <p className="text-sm text-slate-600 dark:text-slate-300">Only a load balancer admin can change these.</p>
        )}
      </SettingsSection>
      <p className="text-xs text-slate-500 dark:text-slate-400">
        Directories: {LB_ACME_DIRECTORIES.join(", ")}. The staging directory issues certificates that browsers do not trust; use it for tests.
      </p>
    </ModuleSettingsPage>
  );
}
