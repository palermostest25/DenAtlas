import type { Metadata } from "next";
import AtlasOrganisation from "@/components/settings/AtlasOrganisation";
import { SettingsPage } from "@/components/settings/SettingsPage";
import { useTranslation } from "@/lib/i18n/server";

export async function generateMetadata(): Promise<Metadata> {
  // oxlint-disable-next-line rules-of-hooks
  const { t } = await useTranslation();
  return {
    title: `${t("atlas.org.title")} | DenAtlas`,
  };
}

export default async function OrganisationPage() {
  // oxlint-disable-next-line rules-of-hooks
  const { t } = await useTranslation();
  return (
    <SettingsPage
      title={t("atlas.org.title")}
      description={t("atlas.org.description")}
    >
      <AtlasOrganisation />
    </SettingsPage>
  );
}
