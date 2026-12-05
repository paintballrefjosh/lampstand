import { notFound } from "next/navigation";
import { SITE_SECTIONS } from "../sections";
import { SiteSettingsPage } from "../site-settings";

export const dynamic = "force-dynamic";

export default async function AdminSiteSettingsSectionPage({ params }: { params: Promise<{ section: string }> }) {
  const { section: slug } = await params;
  const section = SITE_SECTIONS.find((s) => s.slug !== "" && s.slug === slug);
  if (!section) notFound();
  return <SiteSettingsPage section={section} />;
}
