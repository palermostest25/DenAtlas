"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import AtlasModels from "@/components/admin/AtlasModels";
import ConnectedApps from "@/components/admin/ConnectedApps";
import GithubStars from "@/components/admin/GithubStars";
import TodoistImport from "@/components/admin/todoist/TodoistImport";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useTranslation } from "@/lib/i18n/client";
import type { Provider } from "@/server/atlasSetup";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  Compass,
  Database,
  FileJson,
  GitBranch,
  HardDrive,
  ListChecks,
  LoaderCircle,
  Server,
  Sparkles,
} from "lucide-react";

const sources = [
  ["github", "GitHub", GitBranch],
  ["arcane", "Arcane", Server],
  ["proxmox", "Proxmox VE", Server],
  ["truenas", "TrueNAS", HardDrive],
  ["network", "Home Network Discovery", Compass],
  ["todoist", "Todoist", ListChecks],
  ["gitlab", "GitLab", GitBranch],
  ["gitea", "Gitea", GitBranch],
  ["linkwarden", "Linkwarden", Database],
  ["paperless", "Paperless-ngx", FileJson],
  ["raindrop", "Raindrop.io", Database],
  ["homeassistant", "Home Assistant", Server],
  ["json", "JSON", FileJson],
] as const;
type Saved = Partial<
  Record<
    Provider,
    {
      origin: string;
      detail: string;
      username?: string;
      lan?: boolean;
      anonymous?: boolean;
    }
  >
>;
const endpoint = "/api/atlas/setup";
async function request(body?: unknown) {
  const res = await fetch(
    endpoint,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : { cache: "no-store" },
  );
  if (!res.ok) throw Error("Setup failed");
  return res.json();
}

function Restore() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [progress, setProgress] = useState("");
  const [running, setRunning] = useState(false);
  async function restore(file: File) {
    setRunning(true);
    let total = 0;
    try {
      const reader = file
        .stream()
        .pipeThrough(new TextDecoderStream("utf-8", { fatal: true }))
        .getReader();
      let rest = "";
      let records: unknown[] = [];
      let bytes = 0;
      async function flush() {
        if (!records.length) return;
        await request({ action: "restore", records });
        total += records.length;
        records = [];
        bytes = 0;
      }
      try {
        while (true) {
          const { value = "", done } = await reader.read();
          const lines = (rest + value).split("\n");
          rest = done ? "" : lines.pop()!;
          if (rest.length > 250000) throw Error("Invalid line");
          for (const line of lines) {
            if (!line.trim()) continue;
            const length = new TextEncoder().encode(line).length;
            if (records.length >= 100 || bytes + length > 490000) await flush();
            records.push(JSON.parse(line));
            bytes += length + 1;
          }
          if (done) break;
        }
        await flush();
      } finally {
        await reader.cancel();
      }
      setProgress(t("atlas.import_result", { total }));
    } catch {
      setProgress(t("atlas.recover_error", { total }));
    } finally {
      setRunning(false);
      void client.invalidateQueries({ queryKey: ["atlas"] });
    }
  }
  return (
    <details className="rounded-xl border p-4 text-sm">
      <summary className="cursor-pointer font-medium">
        {t("atlas.recover")}
      </summary>
      <p className="my-3 text-muted-foreground">{t("atlas.recover_hint")}</p>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          const file = new FormData(e.currentTarget).get("backup");
          if (file instanceof File) void restore(file);
        }}
      >
        <Input
          type="file"
          accept=".jsonl"
          name="backup"
          aria-label={t("atlas.recover")}
          required
          disabled={running}
        />
        <Button type="submit" disabled={running}>
          {t("atlas.recover")}
        </Button>
        <p role="status">{running ? t("atlas.recover_progress") : progress}</p>
      </form>
    </details>
  );
}

export default function Setup() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const { data, isError, refetch } = useQuery<Saved>({
    queryKey: ["atlas-setup"],
    gcTime: 0,
    retry: false,
    queryFn: () => request(),
  });
  // Set when Todoist sends the owner back here.
  const todoist = useSearchParams().get("todoist");
  const [open, setOpen] = useState<Provider | null>(todoist ? "todoist" : null);
  const [filter, setFilter] = useState("");
  const [login, setLogin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(
    todoist
      ? t(
          todoist === "connected"
            ? "atlas.todoist_connected"
            : "atlas.todoist_failed",
        )
      : "",
  );
  const loaded = !!data;
  useEffect(() => {
    if (todoist && loaded)
      document.getElementById("todoist")?.scrollIntoView({ block: "center" });
  }, [todoist, loaded]);
  const [organizing, setOrganizing] = useState(false);
  const [dbStatus, setDbStatus] = useState("");
  const { data: catalog } = useQuery<{
    totalRecords: number;
    indexedCount: number;
    rawCount: number;
    tags: { name: string; count: number }[];
    factKeys: { name: string; count: number }[];
  }>({
    queryKey: ["atlas-catalog-setup"],
    gcTime: 0,
    retry: false,
    queryFn: async () => {
      const res = await fetch("/api/atlas?catalog", { cache: "no-store" });
      if (!res.ok) throw Error();
      return res.json();
    },
  });
  async function organizeRaw() {
    if (organizing) return;
    setOrganizing(true);
    setDbStatus("");
    try {
      const res = await fetch("/api/atlas?organize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ batch: true, limit: 10 }),
      });
      if (!res.ok) throw Error();
      const result = await res.json();
      setDbStatus(
        t("atlas.organize_done", {
          indexed: result.indexed,
          remaining: result.remaining,
        }),
      );
      void client.invalidateQueries({ queryKey: ["atlas-catalog-setup"] });
      void client.invalidateQueries({ queryKey: ["atlas"] });
    } catch {
      setDbStatus(t("atlas.organize_error"));
    } finally {
      setOrganizing(false);
    }
  }
  async function update(
    name: Provider,
    action: "import" | "remove" | "save",
    form?: HTMLFormElement,
  ) {
    setBusy(true);
    setMessage("");
    try {
      const fields = form ? Object.fromEntries(new FormData(form)) : undefined;
      const result = await request({
        name,
        action,
        value: fields
          ? {
              ...fields,
              lan: fields.lan === "on",
              anonymous:
                name === "github" && login && !String(fields.key ?? "").trim()
                  ? true
                  : undefined,
            }
          : undefined,
      });
      if (action === "import") {
        setMessage(t("atlas.import_result", { total: result.count }));
        void client.invalidateQueries({ queryKey: ["atlas"] });
      } else {
        const secret =
          form?.querySelector<HTMLInputElement>('input[name="key"]');
        if (secret) secret.value = "";
        client.setQueryData(["atlas-setup"], result);
        void client.invalidateQueries({ queryKey: ["atlas-conversation"] });
        setMessage(
          t(action === "save" ? "atlas.saved_config" : "atlas.removed_config"),
        );
      }
    } catch {
      setMessage(t("atlas.setup_error"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="mx-auto w-full max-w-3xl space-y-7 pb-12">
      <header className="space-y-3 rounded-2xl border border-teal-700/20 bg-gradient-to-br from-teal-50 via-background to-background p-5 dark:from-teal-950/50 sm:p-7">
        <div className="flex items-center gap-2 text-sm font-semibold text-teal-800 dark:text-teal-300">
          <Compass className="size-5" />
          {t("atlas.setup")}
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">
          {t("atlas.ready")}
        </h1>
        <p className="text-sm text-muted-foreground">{t("atlas.optional")}</p>
        <Button asChild>
          <Link href="/dashboard/bookmarks">
            {t("atlas.open")}
            <ArrowRight className="size-4" />
          </Link>
        </Button>
      </header>
      {data && <AtlasModels data={data} />}
      <ConnectedApps />
      <section className="space-y-3">
        <h2 className="font-semibold">{t("atlas.connect")}</h2>
        <Input
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={t("atlas.connections_filter")}
          aria-label={t("atlas.connections_filter")}
        />
        {isError ? (
          <Button onClick={() => void refetch()}>{t("actions.retry")}</Button>
        ) : !data ? (
          <p>{t("atlas.loading")}</p>
        ) : (
          <div className="divide-y rounded-2xl border">
            {sources
              .filter(([, title]) =>
                title.toLowerCase().includes(filter.toLowerCase()),
              )
              .map(([name, title, Icon]) => {
                const active = open === name;
                const saved = data[name];
                return (
                  <div key={name} id={name} className="scroll-mt-20">
                    <button
                      type="button"
                      aria-expanded={active}
                      disabled={busy}
                      onClick={() => {
                        setLogin(
                          saved
                            ? !!saved.username
                            : name === "arcane" ||
                                name === "truenas" ||
                                name === "proxmox" ||
                                name === "github",
                        );
                        setOpen(active ? null : name);
                        setMessage("");
                      }}
                      className="flex w-full items-center gap-3 rounded-xl p-4 text-left text-sm font-medium hover:bg-muted/60"
                    >
                      <Icon className="size-5 text-muted-foreground" />
                      {title}
                      <span className="ms-auto flex items-center gap-1 text-xs text-muted-foreground">
                        {saved ? (
                          <>
                            <Check className="size-4 text-teal-700 dark:text-teal-300" />
                            {t("atlas.linked")}
                          </>
                        ) : (
                          t("atlas.local_only")
                        )}
                      </span>
                      <ChevronDown
                        className={active ? "size-4 rotate-180" : "size-4"}
                      />
                    </button>
                    {active && (
                      <form
                        key={JSON.stringify(saved)}
                        className="space-y-4 px-4 pb-5 text-sm"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void update(name, "save", e.currentTarget);
                        }}
                      >
                        <p className="text-muted-foreground">
                          {t(
                            name === "todoist"
                              ? "atlas.todoist_help"
                              : "atlas.source_help",
                          )}
                        </p>
                        {name === "todoist" && (
                          <Button
                            type="button"
                            variant={saved ? "outline" : "default"}
                            onClick={() =>
                              window.location.assign("/api/atlas/todoist")
                            }
                          >
                            {t(
                              saved
                                ? "atlas.todoist_reconnect"
                                : "atlas.todoist_connect",
                            )}
                            <ArrowUpRight className="size-4" />
                          </Button>
                        )}
                        {name !== "github" &&
                          name !== "todoist" &&
                          name !== "raindrop" && (
                            <label className="grid gap-2">
                              {t(
                                name === "network"
                                  ? "atlas.network_subnets"
                                  : "atlas.address",
                              )}
                              <Input
                                name="origin"
                                type={name === "network" ? "text" : "url"}
                                required
                                defaultValue={saved?.origin}
                                placeholder={
                                  name === "gitlab"
                                    ? "https://gitlab.com"
                                    : name === "proxmox"
                                      ? "https://192.168.1.3:8006"
                                      : name === "arcane"
                                        ? "http://192.168.1.10"
                                        : name === "truenas"
                                          ? "https://192.168.1.2"
                                          : name === "network"
                                            ? "192.168.1.0/24"
                                            : "https://server.example"
                                }
                              />
                            </label>
                          )}
                        {(name === "arcane" ||
                          name === "proxmox" ||
                          name === "truenas" ||
                          name === "homeassistant") && (
                          <label className="flex gap-2">
                            <input
                              type="checkbox"
                              name="lan"
                              defaultChecked={saved?.lan}
                            />
                            {t(
                              name === "proxmox"
                                ? "atlas.proxmox_lan"
                                : "atlas.lan",
                            )}
                          </label>
                        )}
                        {(name === "arcane" ||
                          name === "truenas" ||
                          name === "proxmox" ||
                          name === "github") && (
                          <>
                            <label className="grid gap-2">
                              {t("atlas.method")}
                              <select
                                className="rounded-lg border bg-background p-2"
                                value={login ? "login" : "key"}
                                onChange={(e) =>
                                  setLogin(e.target.value === "login")
                                }
                              >
                                <option value="login">
                                  {t(
                                    name === "github"
                                      ? "atlas.github_public_mode"
                                      : "atlas.password_mode",
                                  )}
                                </option>
                                <option value="key">
                                  {t(
                                    name === "github"
                                      ? "atlas.github_token_mode"
                                      : "atlas.api_mode",
                                  )}
                                </option>
                              </select>
                            </label>
                            {login && (
                              <label className="grid gap-2">
                                {t(
                                  name === "github"
                                    ? "atlas.github_username"
                                    : "atlas.username",
                                )}
                                <Input
                                  autoComplete="username"
                                  name="username"
                                  defaultValue={saved?.username}
                                  placeholder={
                                    name === "proxmox"
                                      ? "root@pam"
                                      : name === "github"
                                        ? "palermostest25"
                                        : ""
                                  }
                                  required
                                />
                              </label>
                            )}
                            <p className="text-xs text-muted-foreground">
                              {t(
                                name === "proxmox"
                                  ? "atlas.proxmox_hint"
                                  : "atlas.sources_hint",
                              )}
                            </p>
                          </>
                        )}
                        {(name === "json" ||
                          name === "truenas" ||
                          name === "network") && (
                          <label className="grid gap-2">
                            {t(
                              name === "json"
                                ? "atlas.path"
                                : name === "network"
                                  ? "atlas.network_ports"
                                  : "atlas.datasets",
                            )}
                            <Input
                              name="detail"
                              required={name === "json"}
                              defaultValue={saved?.detail}
                              placeholder={
                                name === "json"
                                  ? "/items.json"
                                  : name === "network"
                                    ? "80, 443, 3000, 8080, 8123, 9000 (blank = common web ports)"
                                    : name === "truenas"
                                      ? "Optional datasets (e.g. pool/media)"
                                      : ""
                              }
                            />
                          </label>
                        )}
                        {name !== "json" &&
                          name !== "network" &&
                          !(name === "github" && login) && (
                            <label className="grid gap-2">
                              {t(
                                name === "todoist"
                                  ? "atlas.todoist_token"
                                  : login
                                    ? "atlas.password"
                                    : "atlas.access_key",
                              )}
                              <Input
                                key={String(login)}
                                name="key"
                                type="password"
                                autoComplete="new-password"
                                required={!saved}
                                placeholder={saved ? t("atlas.keep") : ""}
                              />
                            </label>
                          )}
                        <div className="flex flex-wrap gap-2">
                          <Button
                            disabled={busy}
                            type="submit"
                            variant={name === "todoist" ? "outline" : "default"}
                          >
                            {t("atlas.save_config")}
                          </Button>
                          {saved && (
                            <Button
                              disabled={busy}
                              variant="outline"
                              type="button"
                              onClick={() => void update(name, "import")}
                            >
                              {t("atlas.run")}
                            </Button>
                          )}
                          {saved && (
                            <Button
                              disabled={busy}
                              variant="ghost"
                              type="button"
                              onClick={() => void update(name, "remove")}
                            >
                              {t("atlas.forget")}
                            </Button>
                          )}
                        </div>
                        <p role="status">
                          {busy ? t("atlas.loading") : message}
                        </p>
                      </form>
                    )}
                    {active && saved && name === "github" && <GithubStars />}
                    {active && saved && name === "todoist" && <TodoistImport />}
                  </div>
                );
              })}
          </div>
        )}
      </section>
      <section className="space-y-3">
        <h2 className="flex items-center gap-2 font-semibold">
          <Database className="size-4" />
          {t("atlas.manage")}
        </h2>
        <div className="grid gap-2 sm:grid-cols-2">
          {(
            [
              ["/settings/import", "atlas.import_link"],
              ["/settings/backups", "atlas.backup_link"],
              ["/settings/preferences", "atlas.preferences_link"],
              ["/admin/overview", "atlas.health_link"],
            ] as const
          ).map(([href, label]) => (
            <Link
              key={href}
              className="flex items-center justify-between rounded-xl border p-4 text-sm hover:bg-muted"
              href={href}
            >
              {t(label)}
              <ArrowUpRight className="size-4" />
            </Link>
          ))}
        </div>
        {catalog && (
          <div className="space-y-2.5 rounded-xl border p-4 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">{t("atlas.db_panel")}</span>
              {data?.assistant && catalog.rawCount > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={organizing}
                  onClick={() => void organizeRaw()}
                >
                  {organizing ? (
                    <LoaderCircle className="size-4 animate-spin" />
                  ) : (
                    <Sparkles className="size-4 text-teal-700 dark:text-teal-400" />
                  )}
                  {t("atlas.organize_raw", { count: catalog.rawCount })}
                </Button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {t("atlas.db_panel_stats", {
                total: catalog.totalRecords,
                indexed: catalog.indexedCount,
                raw: catalog.rawCount,
                tags: catalog.tags.length,
                facts: catalog.factKeys.length,
              })}
            </p>
            {dbStatus && (
              <p role="status" className="text-xs text-muted-foreground">
                {dbStatus}
              </p>
            )}
          </div>
        )}
        <Restore />
      </section>
    </main>
  );
}
