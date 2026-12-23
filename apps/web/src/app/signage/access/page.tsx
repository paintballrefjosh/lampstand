import { Users } from "lucide-react";
import { ModuleSettingsPage } from "@/components/module-settings";
import { SIGNAGE_SETTINGS_NAV } from "../settings/nav";
import { AccessGroups } from "./access-groups";

export const dynamic = "force-dynamic";

/** Which screens and folders each view-only group may change (docs/signage.md "Editing only some screens"). */
export default function SignageAccessPage() {
  return (
    <ModuleSettingsPage
      title="Who may change what"
      icon={Users}
      nav={SIGNAGE_SETTINGS_NAV}
      intro="A group with the user level on Signage sees everything and changes nothing. Here you can let it change the schedules, playlists and media of chosen screens and folders. Moderators and admins of Signage change everything."
    >
      <AccessGroups />
    </ModuleSettingsPage>
  );
}
