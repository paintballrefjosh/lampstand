import { GENERAL_SECTION } from "./sections";
import { SiteSettingsPage } from "./site-settings";

export const dynamic = "force-dynamic";

export default function AdminSiteSettingsPage() {
  return <SiteSettingsPage section={GENERAL_SECTION} />;
}
