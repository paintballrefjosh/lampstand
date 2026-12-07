import { redirect } from "next/navigation";
import { Settings } from "lucide-react";
import { auth } from "@/lib/auth";
import { loadModuleSettings, settingKeysOf } from "@/lib/load-module-settings";
import { ModuleSettingsPage, SettingsFormSection } from "@/components/module-settings";

export const dynamic = "force-dynamic";

/** Attendance's own settings (docs/module-settings.md): who sees live numbers. */
export default async function AttendanceSettingsPage() {
  const session = await auth();
  if (!session?.user) redirect("/signin");
  const s = await loadModuleSettings(settingKeysOf("attendance"));
  return (
    <ModuleSettingsPage back={{ href: "/attendance", label: "Attendance" }} title="Attendance settings" icon={Settings}>
      <SettingsFormSection
        id="att-live"
        title="Who sees live numbers"
        description="People with read-only access always see every finished event. This decides whether they also see the numbers of an event while it is still on."
        settings={s}
        category="attendance"
        deniedText="Only an Attendance admin can change this."
      />
    </ModuleSettingsPage>
  );
}
