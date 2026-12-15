import type { Metadata } from "next";
import React from "react";
import AtlasHome from "@/components/dashboard/AtlasHome";
import { useTranslation as getTranslation } from "@/lib/i18n/server";
import { getServerAuthSession } from "@/server/auth";

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getTranslation();
  return {
    title: `${t("common.home")} | DenAtlas`,
  };
}

export default async function BookmarksPage() {
  const session = await getServerAuthSession();
  return (
    <div className="space-y-6">
      {session && (
        <AtlasHome
          key={session.user.id}
          userId={session.user.id}
          admin={session.user.role === "admin"}
        />
      )}
    </div>
  );
}
