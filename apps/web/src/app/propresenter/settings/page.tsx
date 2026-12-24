import { redirect } from "next/navigation";
import { Presentation } from "lucide-react";
import { auth } from "@/lib/auth";
import { viewerPermissions } from "@/lib/load-module-settings";
import { ModuleSettingsPage, SettingsSection } from "@/components/module-settings";
import { MachinesEditor } from "./machines-editor";

export const dynamic = "force-dynamic";

/** ProPresenter's own settings (docs/propresenter.md): the ProPresenter 7 computers, where each is and its remote password. */
export default async function ProPresenterSettingsPage() {
  const session = await auth();
  if (!session?.user) redirect("/signin");
  const canAdmin = (await viewerPermissions()).has("propresenter:admin");
  return (
    <ModuleSettingsPage chrome back={{ href: "/propresenter", label: "ProPresenter" }} title="ProPresenter settings" icon={Presentation}>
      <SettingsSection
        id="pp-machines"
        title="ProPresenter computers"
        description="Each computer that runs ProPresenter 7, with its network API switched on (Preferences, Network). Everyone with ProPresenter access can see all of them, and ProPresenter admins can control all of them."
      >
        {canAdmin ? <MachinesEditor /> : <p className="text-sm text-slate-600 dark:text-slate-300">Only a ProPresenter admin can change these.</p>}
      </SettingsSection>
    </ModuleSettingsPage>
  );
}
