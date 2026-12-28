"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { CopyBtnV2 } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/input";
import { useTranslation } from "@/lib/i18n/client";
import type { ConnectedApp } from "@/server/atlasApps";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, MessageCircle } from "lucide-react";

interface Apps {
  url: string;
  apps: ConnectedApp[];
}

async function request(clientId?: string): Promise<Apps> {
  const res = await fetch(
    "/api/atlas/apps",
    clientId
      ? {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clientId }),
        }
      : { cache: "no-store" },
  );
  if (!res.ok) throw new Error("Connected apps failed");
  return res.json();
}

export default function ConnectedApps() {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const { data, isError } = useQuery({
    queryKey: ["atlas-apps"],
    queryFn: () => request(),
  });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const day = (value: string) =>
    new Date(value).toLocaleDateString(i18n.language, { dateStyle: "medium" });

  async function disconnect(clientId: string) {
    setBusy(true);
    setFailed(false);
    try {
      client.setQueryData(["atlas-apps"], await request(clientId));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3">
      <h2 className="flex items-center gap-2 font-semibold">
        <MessageCircle className="size-4" />
        {t("atlas.apps_title")}
      </h2>
      <div className="space-y-4 rounded-2xl border p-4 text-sm">
        <p className="text-muted-foreground">{t("atlas.apps_hint")}</p>
        {data && (
          <div className="grid gap-1.5">
            <label htmlFor="atlas-mcp-url" className="font-medium">
              {t("atlas.apps_address")}
            </label>
            <div className="flex items-center gap-2">
              <Input
                id="atlas-mcp-url"
                readOnly
                value={data.url}
                onFocus={(e) => e.target.select()}
                className="font-mono text-xs"
              />
              <CopyBtnV2 getStringToCopy={() => data.url} />
            </div>
          </div>
        )}
        <ol className="list-decimal space-y-1.5 ps-5 text-muted-foreground">
          <li>{t("atlas.apps_step_open")}</li>
          <li>{t("atlas.apps_step_details")}</li>
          <li>{t("atlas.apps_step_connect")}</li>
          <li>{t("atlas.apps_step_use")}</li>
        </ol>
        <Button asChild variant="outline" size="sm">
          <a
            href="https://chatgpt.com/plugins"
            target="_blank"
            rel="noreferrer"
          >
            {t("atlas.apps_open_chatgpt")}
            <ArrowUpRight className="size-4" />
          </a>
        </Button>
        {data && data.apps.length > 0 && (
          <ul className="divide-y border-t">
            {data.apps.map((app) => (
              <li
                key={app.clientId}
                className="flex items-center justify-between gap-3 py-3 last:pb-0"
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">
                    {app.name ?? t("atlas.apps_unnamed")}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {[
                      app.connectedAt &&
                        t("atlas.apps_connected", {
                          date: day(app.connectedAt),
                        }),
                      app.lastUsedAt &&
                        t("atlas.apps_last_used", {
                          date: day(app.lastUsedAt),
                        }),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void disconnect(app.clientId)}
                >
                  {t("atlas.apps_disconnect")}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {(isError || failed) && (
          <p role="alert" className="text-destructive">
            {t("atlas.apps_error")}
          </p>
        )}
      </div>
    </section>
  );
}
