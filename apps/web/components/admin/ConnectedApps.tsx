"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { CopyBtnV2 } from "@/components/ui/copy-button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useTranslation } from "@/lib/i18n/client";
import type { ConnectedApp } from "@/server/atlasApps";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, MessageCircle } from "lucide-react";

const GUIDES = [
  {
    id: "claude",
    name: "Claude",
    note: "atlas.apps_claude_note",
    steps: [
      "atlas.apps_claude_open",
      "atlas.apps_claude_connect",
      "atlas.apps_claude_use",
    ],
    button: "atlas.apps_claude_button",
    href: (server: string) =>
      `https://claude.ai/customize/connectors?${new URLSearchParams({
        modal: "add-custom-connector",
        connectorName: "DenAtlas",
        connectorUrl: server,
      })}`,
  },
  {
    id: "chatgpt",
    name: "ChatGPT",
    note: "atlas.apps_chatgpt_note",
    steps: [
      "atlas.apps_chatgpt_open",
      "atlas.apps_chatgpt_details",
      "atlas.apps_chatgpt_connect",
      "atlas.apps_chatgpt_use",
    ],
    button: "atlas.apps_chatgpt_button",
    href: () => "https://chatgpt.com/plugins",
  },
  {
    id: "gemini",
    name: "Gemini",
    note: "atlas.apps_gemini_note",
    steps: [
      "atlas.apps_gemini_open",
      "atlas.apps_gemini_connect",
      "atlas.apps_gemini_use",
    ],
    button: "atlas.apps_gemini_button",
    href: () => "https://gemini.google.com/",
  },
] as const;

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
        {data && (
          <Tabs defaultValue="claude">
            <TabsList className="grid w-full grid-cols-3 sm:inline-flex sm:w-auto">
              {GUIDES.map(({ id, name }) => (
                <TabsTrigger key={id} value={id}>
                  {name}
                </TabsTrigger>
              ))}
            </TabsList>
            {GUIDES.map(({ id, note, steps, button, href }) => (
              <TabsContent key={id} value={id} className="mt-3 space-y-3">
                <p>{t(note)}</p>
                <ol className="list-decimal space-y-1.5 ps-5 text-muted-foreground">
                  {steps.map((step) => (
                    <li key={step}>{t(step)}</li>
                  ))}
                </ol>
                <Button asChild variant="outline" size="sm">
                  <a href={href(data.url)} target="_blank" rel="noreferrer">
                    {t(button)}
                    <ArrowUpRight className="size-4" />
                  </a>
                </Button>
              </TabsContent>
            ))}
          </Tabs>
        )}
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
