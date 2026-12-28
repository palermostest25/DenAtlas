"use client";

import { useState } from "react";
import { ActionButton } from "@/components/ui/action-button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useTranslation } from "@/lib/i18n/client";
import { AlertCircle, PencilLine, Search, Sparkles } from "lucide-react";

export default function ConnectApp({
  app,
  email,
  host,
  canWrite,
}: {
  app: string;
  email: string;
  host: string;
  canWrite: boolean;
}) {
  const { t } = useTranslation();
  const [pending, setPending] = useState<"allow" | "deny" | null>(null);
  const [failed, setFailed] = useState(false);

  async function answer(accept: boolean) {
    setPending(accept ? "allow" : "deny");
    setFailed(false);
    try {
      const response = await fetch("/api/auth/oauth2/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          accept,
          oauth_query: window.location.search.slice(1),
        }),
      });
      if (!response.ok) throw new Error();
      const { url } = await response.json();
      window.location.assign(url);
    } catch {
      setFailed(true);
      setPending(null);
    }
  }

  return (
    <Card className="w-full rounded-2xl shadow-sm">
      <CardHeader className="text-center">
        <CardTitle className="text-xl font-semibold">
          {t("atlas.connect_title", { app })}
        </CardTitle>
        <CardDescription>{t("atlas.connect_as", { email })}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <ul className="space-y-3 text-sm">
          <li className="flex items-center gap-3">
            <Search className="size-4 shrink-0 text-teal-700 dark:text-teal-300" />
            {t("atlas.connect_read")}
          </li>
          {canWrite && (
            <>
              <li className="flex items-center gap-3">
                <PencilLine className="size-4 shrink-0 text-teal-700 dark:text-teal-300" />
                {t("atlas.connect_write")}
              </li>
              <li className="flex items-center gap-3">
                <Sparkles className="size-4 shrink-0 text-teal-700 dark:text-teal-300" />
                {t("atlas.connect_organise")}
              </li>
            </>
          )}
        </ul>
        {failed && (
          <p
            role="alert"
            className="flex items-start gap-2 text-sm font-medium text-destructive"
          >
            <AlertCircle className="mt-0.5 size-4 shrink-0" />
            {t("atlas.connect_error")}
          </p>
        )}
        <div className="grid grid-cols-2 gap-3">
          <ActionButton
            ignoreDemoMode
            variant="outline"
            loading={pending === "deny"}
            disabled={pending !== null}
            onClick={() => void answer(false)}
          >
            {t("atlas.connect_deny")}
          </ActionButton>
          <ActionButton
            ignoreDemoMode
            loading={pending === "allow"}
            disabled={pending !== null}
            onClick={() => void answer(true)}
          >
            {t("atlas.connect_allow")}
          </ActionButton>
        </div>
        <p className="text-center text-xs text-muted-foreground">
          {t("atlas.connect_return", { host })}
        </p>
      </CardContent>
    </Card>
  );
}
