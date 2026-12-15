import type { Metadata } from "next";
import React from "react";
import AtlasHome from "@/components/dashboard/AtlasHome";
import Bookmarks from "@/components/dashboard/bookmarks/Bookmarks";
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
  const { t } = await getTranslation();
  return (
    <div className="space-y-6">
      {session && (
        <AtlasHome
          key={session.user.id}
          userId={session.user.id}
          admin={session.user.role === "admin"}
        />
      )}
      <Bookmarks
        query={{ archived: false }}
        showEditorCard={true}
        header={<h2 className="font-semibold">{t("common.bookmarks")}</h2>}
      />
    </div>
  );
}
