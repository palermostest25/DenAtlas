"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { useTranslation } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import { useQuery } from "@tanstack/react-query";
import {
  Check,
  FileUp,
  Import,
  LoaderCircle,
  PlugZap,
  RefreshCw,
} from "lucide-react";

import type { ImportSource } from "@karakeep/shared/import-export";
import { parseImportFile } from "@karakeep/shared/import-export";
import { BookmarkTypes } from "@karakeep/shared/types/bookmarks";

interface SourceOption {
  id: string;
  label: string;
  parser: ImportSource | "auto";
  accept: string;
  hint:
    | "atlas.import_hint_auto"
    | "atlas.import_hint_chrome"
    | "atlas.import_hint_firefox"
    | "atlas.import_hint_safari"
    | "atlas.import_hint_edge"
    | "atlas.import_hint_linkwarden"
    | "atlas.import_hint_file";
}

// Browsers export the same Netscape HTML file, so they share one parser and
// differ only by label and the export steps shown.
const SOURCES: SourceOption[] = [
  {
    id: "auto",
    label: "Any file",
    parser: "auto",
    accept: ".html,.htm,.json,.csv,.txt",
    hint: "atlas.import_hint_auto",
  },
  {
    id: "Chrome",
    label: "Chrome",
    parser: "html",
    accept: ".html,.htm",
    hint: "atlas.import_hint_chrome",
  },
  {
    id: "Firefox",
    label: "Firefox",
    parser: "html",
    accept: ".html,.htm",
    hint: "atlas.import_hint_firefox",
  },
  {
    id: "Safari",
    label: "Safari",
    parser: "html",
    accept: ".html,.htm",
    hint: "atlas.import_hint_safari",
  },
  {
    id: "Edge",
    label: "Edge",
    parser: "html",
    accept: ".html,.htm",
    hint: "atlas.import_hint_edge",
  },
  {
    id: "Brave",
    label: "Brave",
    parser: "html",
    accept: ".html,.htm",
    hint: "atlas.import_hint_chrome",
  },
  {
    id: "Linkwarden",
    label: "Linkwarden",
    parser: "linkwarden",
    accept: ".json",
    hint: "atlas.import_hint_linkwarden",
  },
  {
    id: "Pocket",
    label: "Pocket",
    parser: "pocket",
    accept: ".csv",
    hint: "atlas.import_hint_file",
  },
  {
    id: "Karakeep",
    label: "Karakeep / Hoarder",
    parser: "karakeep",
    accept: ".json",
    hint: "atlas.import_hint_file",
  },
  {
    id: "Omnivore",
    label: "Omnivore",
    parser: "omnivore",
    accept: ".json",
    hint: "atlas.import_hint_file",
  },
  {
    id: "Instapaper",
    label: "Instapaper",
    parser: "instapaper",
    accept: ".csv",
    hint: "atlas.import_hint_file",
  },
  {
    id: "Readwise",
    label: "Readwise Reader",
    parser: "readwise-reader",
    accept: ".csv",
    hint: "atlas.import_hint_file",
  },
  {
    id: "mymind",
    label: "mymind",
    parser: "mymind",
    accept: ".csv",
    hint: "atlas.import_hint_file",
  },
  {
    id: "Matter",
    label: "Matter",
    parser: "matter",
    accept: ".csv",
    hint: "atlas.import_hint_file",
  },
  {
    id: "OneTab",
    label: "OneTab",
    parser: "onetab",
    accept: ".txt",
    hint: "atlas.import_hint_file",
  },
  {
    id: "Tabs",
    label: "Tab Session Manager",
    parser: "tab-session-manager",
    accept: ".json",
    hint: "atlas.import_hint_file",
  },
];

// Connectors whose records are personal bookmarks or documents.
const IMPORTABLE = [
  "linkwarden",
  "raindrop",
  "github",
  "proxmox",
  "gitlab",
  "gitea",
  "arcane",
  "truenas",
  "network",
  "paperless",
  "homeassistant",
  "todoist",
  "json",
];

interface ImportItem {
  url?: string;
  title: string;
  notes?: string;
  tags: string[];
  folders: string[];
  addedAt?: number;
}

interface Parsed {
  source: string;
  files: string[];
  items: ImportItem[];
  folders: number;
}

function detect(text: string): ImportSource[] {
  const head = text.slice(0, 200).trimStart().toUpperCase();
  if (head.startsWith("<!DOCTYPE NETSCAPE-BOOKMARK-FILE-1>")) return ["html"];
  if (head.startsWith("{") || head.startsWith("["))
    return ["linkwarden", "karakeep", "omnivore", "tab-session-manager"];
  if (head.includes(",") && head.includes("\n"))
    return ["pocket", "instapaper", "readwise-reader", "mymind", "matter"];
  return ["onetab"];
}

function parseFile(text: string, option: SourceOption) {
  const clean = text.replace(/^﻿/, "").trimStart();
  const parsers = option.parser === "auto" ? detect(clean) : [option.parser];
  let lastError: unknown;
  for (const parser of parsers) {
    try {
      const { bookmarks } = parseImportFile(parser, clean);
      if (!bookmarks.length) continue;
      const label =
        option.parser !== "auto"
          ? option.label
          : parser === "html"
            ? "Browser"
            : (SOURCES.find((s) => s.parser === parser)?.id ?? parser);
      return {
        label,
        items: bookmarks.map((b): ImportItem => ({
          url:
            b.content?.type === BookmarkTypes.LINK ? b.content.url : undefined,
          title: b.title ?? "",
          notes:
            [
              b.content?.type === BookmarkTypes.TEXT ? b.content.text : "",
              b.notes ?? "",
            ]
              .filter(Boolean)
              .join("\n")
              .slice(0, 4000) || undefined,
          tags: b.tags.slice(0, 30),
          folders: (b.paths[0] ?? []).slice(0, 12),
          addedAt: b.addDate,
        })),
      };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error("empty");
}

export default function AtlasImport({
  admin,
  onImported,
}: {
  admin?: boolean;
  onImported: () => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [option, setOption] = useState<SourceOption>(SOURCES[0]);
  const [parsed, setParsed] = useState<Parsed | null>(null);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [result, setResult] = useState<{
    added: number;
    duplicates: number;
    skipped: number;
    organizing: boolean;
  } | null>(null);
  const [connector, setConnector] = useState<{
    name: string;
    state: "busy" | "done" | "error";
    count?: number;
  } | null>(null);
  const input = useRef<HTMLInputElement>(null);

  const { data: connections } = useQuery<Record<string, { origin: string }>>({
    queryKey: ["atlas-connections"],
    enabled: open && !!admin,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const r = await fetch("/api/atlas/setup", { signal, cache: "no-store" });
      if (!r.ok) throw Error();
      return r.json();
    },
  });
  const connected = Object.keys(connections ?? {}).filter((name) =>
    IMPORTABLE.includes(name),
  );

  function reset() {
    setParsed(null);
    setError("");
    setProgress(null);
    setResult(null);
    if (input.current) input.current.value = "";
  }

  async function readFiles(list: FileList | null) {
    // Copy first: reset() clears the input, which empties its live FileList.
    const files = Array.from(list ?? []);
    if (!files.length) return;
    reset();
    const items: ImportItem[] = [];
    const names: string[] = [];
    let label = option.label;
    try {
      for (const file of files) {
        const out = parseFile(await file.text(), option);
        label = out.label;
        items.push(...out.items);
        names.push(file.name);
      }
    } catch {
      setError(t("atlas.import_parse_error"));
      return;
    }
    if (!items.length) {
      setError(t("atlas.import_empty"));
      return;
    }
    setParsed({
      source: label,
      files: names,
      items,
      folders: new Set(items.map((i) => i.folders.join("/")).filter(Boolean))
        .size,
    });
  }

  async function upload() {
    if (!parsed) return;
    setError("");
    setProgress(0);
    const total = { added: 0, duplicates: 0, skipped: 0, organizing: false };
    try {
      for (let i = 0; i < parsed.items.length; i += 200) {
        const response = await fetch("/api/atlas?import", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            source: parsed.source,
            items: parsed.items.slice(i, i + 200),
          }),
        });
        if (!response.ok) throw Error();
        const chunk = await response.json();
        total.added += chunk.added;
        total.duplicates += chunk.duplicates;
        total.skipped += chunk.skipped;
        total.organizing ||= chunk.organizing;
        setProgress(Math.min(parsed.items.length, i + 200));
      }
      setResult(total);
      setParsed(null);
      onImported();
    } catch {
      setError(t("atlas.import_upload_error"));
    } finally {
      setProgress(null);
    }
  }

  async function importConnector(name: string) {
    setConnector({ name, state: "busy" });
    try {
      const r = await fetch("/api/atlas/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "import", name }),
      });
      if (!r.ok) throw Error();
      const { count } = await r.json();
      setConnector({ name, state: "done", count });
      onImported();
    } catch {
      setConnector({ name, state: "error" });
    }
  }

  const busy = progress !== null;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (busy) return;
        setOpen(next);
        if (!next) reset();
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          aria-label={t("atlas.import_title")}
          className="h-12 gap-2 rounded-xl bg-background px-4"
        >
          <Import className="size-4" />
          <span className="hidden sm:inline">{t("atlas.import_button")}</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t("atlas.import_title")}</DialogTitle>
          <DialogDescription>{t("atlas.import_description")}</DialogDescription>
        </DialogHeader>

        <section className="space-y-3">
          <h3 className="text-sm font-semibold">{t("atlas.import_files")}</h3>
          <div
            className="flex flex-wrap gap-1.5"
            role="radiogroup"
            aria-label={t("atlas.import_files")}
          >
            {SOURCES.map((s) => (
              <button
                key={s.id}
                type="button"
                role="radio"
                aria-checked={option.id === s.id}
                disabled={busy}
                onClick={() => {
                  setOption(s);
                  reset();
                }}
                className={cn(
                  "rounded-full border px-3 py-1 text-xs font-medium transition-colors hover:bg-muted",
                  option.id === s.id &&
                    "border-teal-700 bg-teal-700 text-white hover:bg-teal-800 dark:border-teal-500 dark:bg-teal-600",
                )}
              >
                {s.id === "auto" ? t("atlas.import_any") : s.label}
              </button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            {t(option.hint, { source: option.label })}
          </p>
          {/* The transparent input covers the zone, so dropping files onto it
              uses the browser's native file input handling. */}
          <label className="relative flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-6 text-center text-sm focus-within:ring-2 focus-within:ring-ring hover:bg-muted/50">
            <FileUp className="size-6 text-teal-700 dark:text-teal-400" />
            <span className="font-medium">{t("atlas.import_drop")}</span>
            <input
              ref={input}
              type="file"
              multiple
              className="absolute inset-0 cursor-pointer opacity-0"
              accept={option.accept}
              disabled={busy}
              onChange={(e) => void readFiles(e.target.files)}
            />
          </label>

          {parsed && (
            <div className="space-y-3 rounded-xl border bg-muted/40 p-3 text-sm">
              <p>
                {t("atlas.import_ready", {
                  count: parsed.items.length,
                  folders: parsed.folders,
                  source: parsed.source,
                })}
              </p>
              <ul className="max-h-28 space-y-0.5 overflow-y-auto text-xs text-muted-foreground">
                {parsed.items.slice(0, 6).map((item, i) => (
                  <li key={i} className="truncate">
                    {item.folders.length
                      ? item.folders.join(" › ") + " · "
                      : ""}
                    {item.title || item.url}
                  </li>
                ))}
              </ul>
              {busy && (
                <Progress
                  value={((progress ?? 0) / parsed.items.length) * 100}
                  aria-label={t("atlas.import_uploading")}
                />
              )}
              <Button
                type="button"
                className="w-full bg-teal-700 text-white hover:bg-teal-800"
                disabled={busy}
                onClick={() => void upload()}
              >
                {busy ? (
                  <LoaderCircle className="size-4 animate-spin" />
                ) : (
                  <Import className="size-4" />
                )}
                {busy
                  ? t("atlas.import_uploading_count", {
                      done: progress,
                      total: parsed.items.length,
                    })
                  : t("atlas.import_go", { count: parsed.items.length })}
              </Button>
            </div>
          )}

          {result && (
            <div
              role="status"
              className="flex gap-2 rounded-xl border border-teal-600/30 bg-teal-50 p-3 text-sm dark:bg-teal-950/40"
            >
              <Check className="mt-0.5 size-4 shrink-0 text-teal-700 dark:text-teal-400" />
              <div>
                <p className="font-medium">
                  {t("atlas.import_done", {
                    added: result.added,
                    duplicates: result.duplicates,
                    skipped: result.skipped,
                  })}
                </p>
                <p className="text-muted-foreground">
                  {!result.added
                    ? null
                    : result.organizing
                      ? t("atlas.import_organizing")
                      : t("atlas.import_no_ai")}
                </p>
              </div>
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </section>

        {admin && (
          <section className="space-y-2 border-t pt-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">
                {t("atlas.import_connected")}
              </h3>
              <Link
                href="/admin/setup"
                className="text-xs font-medium text-teal-800 hover:underline dark:text-teal-300"
              >
                {t("atlas.import_add_connection")}
              </Link>
            </div>
            {connected.length ? (
              <ul className="divide-y rounded-xl border">
                {connected.map((name) => (
                  <li
                    key={name}
                    className="flex items-center justify-between gap-2 px-3 py-2 text-sm"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <PlugZap className="size-4 shrink-0 text-teal-700 dark:text-teal-400" />
                      <span className="font-medium capitalize">{name}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {connections?.[name]?.origin}
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2 text-xs">
                      {connector?.name === name &&
                        connector.state === "done" && (
                          <span className="text-muted-foreground">
                            {t("atlas.import_result", {
                              total: connector.count,
                            })}
                          </span>
                        )}
                      {connector?.name === name &&
                        connector.state === "error" && (
                          <span className="text-destructive">
                            {t("atlas.import_connector_error")}
                          </span>
                        )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={connector?.state === "busy"}
                        onClick={() => void importConnector(name)}
                      >
                        {connector?.name === name &&
                        connector.state === "busy" ? (
                          <LoaderCircle className="size-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="size-3.5" />
                        )}
                        {t("atlas.run")}
                      </Button>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t("atlas.import_no_connections")}
              </p>
            )}
          </section>
        )}
      </DialogContent>
    </Dialog>
  );
}
