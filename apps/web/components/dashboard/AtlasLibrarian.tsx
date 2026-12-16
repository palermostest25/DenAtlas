"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Textarea } from "@/components/ui/textarea";
import { useTranslation } from "@/lib/i18n/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bot,
  CircleAlert,
  Database,
  LoaderCircle,
  Pause,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Tags,
  Wand2,
} from "lucide-react";

interface SyncInfo {
  running: boolean;
  lastRunAt: string | null;
  nextRunAt: string | null;
  intervalHours: number;
  results: {
    name: string;
    status: "ok" | "error";
    total: number;
    added: number;
  }[];
}

interface Status {
  running: boolean;
  phase: "idle" | "organizing" | "tidying";
  processed: number;
  indexed: number;
  reused: number;
  local: number;
  failed: number;
  merged: number;
  finishedAt: string | null;
  model: string | null;
  error: string | null;
  total: number;
  organised: number;
  remaining: number;
  failedTotal: number;
  tags: number;
  unsyncedBookmarks?: number;
  organizeInstructions?: string;
  sync?: SyncInfo;
  hasModels: boolean;
}

const PRESETS = [
  "Group homelab services by purpose (pdf, media, monitoring, networking, storage, ai) with clear human titles and clickable descriptions.",
  "Keep tags short, singular, and lowercase. Tag GitHub repos by language and main use case, and merge duplicate tags.",
  "Organise everything cleanly into a concise personal directory: services, tools, references, and tutorials with 2-4 consistent tags each.",
];

/** Status strip and AI organisation controls for the background librarian. */
export default function AtlasLibrarian({
  userId,
  onProgress,
}: {
  userId: string;
  onProgress: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [sending, setSending] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);
  const [customDraft, setCustomDraft] = useState<string | null>(null);
  const [saveRules, setSaveRules] = useState(true);
  const [reorganizeAll, setReorganizeAll] = useState(false);

  const { data } = useQuery<Status>({
    queryKey: ["atlas-librarian", userId],
    retry: false,
    gcTime: 0,
    refetchInterval: (query) =>
      query.state.data?.running || query.state.data?.sync?.running
        ? 2500
        : 30000,
    queryFn: async ({ signal }) => {
      const r = await fetch("/api/atlas?librarian", {
        signal,
        cache: "no-store",
      });
      if (!r.ok) throw Error();
      return r.json();
    },
  });

  // Refresh the library while the librarian works, and once when it stops.
  const seen = useRef<number>(0);
  useEffect(() => {
    if (!data) return;
    const marker =
      data.processed + data.merged + data.total + (data.running ? 0 : 1e9);
    if (marker !== seen.current) {
      if (seen.current) onProgress();
      seen.current = marker;
    }
  }, [data, onProgress]);

  async function act(
    action:
      | "start"
      | "stop"
      | "tidy"
      | "retry"
      | "reorganize"
      | "sync_bookmarks"
      | "sync_all",
    extra?: {
      instructions?: string;
      saveInstructions?: boolean;
      includeEdited?: boolean;
    },
  ) {
    if (action === "sync_all" || action === "sync_bookmarks") setSyncing(true);
    else setSending(true);
    try {
      const r = await fetch("/api/atlas?librarian", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...extra }),
      });
      if (r.ok) {
        const next = await r.json();
        client.setQueryData(["atlas-librarian", userId], {
          ...data,
          ...next,
        });
        onProgress();
      }
    } finally {
      setSending(false);
      setSyncing(false);
    }
  }

  if (!data) return null;
  if (!data.hasModels)
    return (
      <Link
        href="/admin/setup"
        className="flex items-center gap-2 rounded-xl border border-dashed px-3 py-2 text-xs font-medium text-teal-800 hover:bg-muted dark:text-teal-300"
      >
        <Bot className="size-4" />
        {t("atlas.librarian_setup")}
      </Link>
    );
  const unsynced = data.unsyncedBookmarks ?? 0;
  const hasAutoSync = Boolean(data.sync && data.sync.intervalHours > 0);
  if (!data.total && !unsynced && !hasAutoSync) return null;

  const percent = data.total
    ? Math.round(((data.total - data.remaining) / data.total) * 100)
    : 100;
  const instructions = customDraft ?? data.organizeInstructions ?? "";

  return (
    <div className="space-y-2 rounded-xl border bg-background/80 px-3 py-2.5 text-xs shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2" role="status">
          {data.running || syncing || data.sync?.running ? (
            <LoaderCircle className="size-4 shrink-0 animate-spin text-teal-700 dark:text-teal-400" />
          ) : data.error ? (
            <CircleAlert className="size-4 shrink-0 text-amber-600" />
          ) : (
            <Bot className="size-4 shrink-0 text-teal-700 dark:text-teal-400" />
          )}
          <span className="font-medium">
            {syncing || data.sync?.running
              ? t("atlas.librarian_syncing")
              : data.running
                ? data.phase === "tidying"
                  ? t("atlas.librarian_tidying")
                  : t("atlas.librarian_running", {
                      done: data.processed,
                      remaining: data.remaining,
                    })
                : data.error
                  ? t("atlas.librarian_error")
                  : data.remaining
                    ? t("atlas.librarian_waiting", { count: data.remaining })
                    : t("atlas.librarian_done", {
                        total: data.total,
                        tags: data.tags,
                      })}
          </span>
          {!data.running &&
            data.finishedAt &&
            data.processed + data.merged > 0 && (
              <span className="hidden text-muted-foreground sm:inline">
                {t("atlas.librarian_last", {
                  indexed: data.indexed + data.reused,
                  merged: data.merged,
                })}
              </span>
            )}
          {data.running && data.model && (
            <span className="hidden truncate text-muted-foreground sm:inline">
              · {data.model}
            </span>
          )}
          {!data.running && hasAutoSync && data.sync && (
            <span className="hidden text-muted-foreground md:inline">
              ·{" "}
              {t("atlas.librarian_autosync", {
                hours: data.sync.intervalHours,
              })}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {data.running ? (
            <Button
              size="sm"
              variant="outline"
              className="h-7 gap-1 text-xs"
              disabled={sending}
              onClick={() => void act("stop")}
            >
              <Pause className="size-3.5" />
              {t("atlas.librarian_pause")}
            </Button>
          ) : (
            <>
              {unsynced > 0 && (
                <Button
                  size="sm"
                  className="h-7 gap-1 bg-teal-700 text-xs text-white hover:bg-teal-800"
                  disabled={syncing || sending}
                  onClick={() => void act("sync_bookmarks")}
                >
                  <Database className="size-3.5" />
                  {t("atlas.librarian_sync_bookmarks", { count: unsynced })}
                </Button>
              )}
              {data.remaining > 0 && (
                <Button
                  size="sm"
                  className="h-7 gap-1 bg-teal-700 text-xs text-white hover:bg-teal-800"
                  disabled={sending}
                  onClick={() => void act("start")}
                >
                  <Sparkles className="size-3.5" />
                  {t("atlas.librarian_start")}
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                className="h-7 gap-1 text-xs"
                disabled={sending}
                aria-expanded={promptOpen}
                onClick={() => setPromptOpen(!promptOpen)}
              >
                <Wand2 className="size-3.5 text-teal-700 dark:text-teal-400" />
                {t("atlas.librarian_prompt_btn")}
              </Button>
              {hasAutoSync && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 text-xs"
                  disabled={syncing || sending || data.sync?.running}
                  onClick={() => void act("sync_all")}
                >
                  <RefreshCw
                    className={
                      syncing || data.sync?.running
                        ? "size-3.5 animate-spin"
                        : "size-3.5"
                    }
                  />
                  {t("atlas.librarian_sync_all")}
                </Button>
              )}
              {data.failedTotal > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 text-xs"
                  disabled={sending}
                  onClick={() => void act("retry")}
                >
                  <RotateCcw className="size-3.5" />
                  {t("atlas.librarian_retry", { count: data.failedTotal })}
                </Button>
              )}
              {data.tags > 1 && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 text-xs"
                  disabled={sending}
                  onClick={() => void act("tidy")}
                >
                  <Tags className="size-3.5" />
                  {t("atlas.librarian_tidy")}
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {promptOpen && !data.running && (
        <form
          className="space-y-2 border-t pt-2"
          onSubmit={(e) => {
            e.preventDefault();
            setPromptOpen(false);
            void act(reorganizeAll ? "reorganize" : "start", {
              instructions,
              saveInstructions: saveRules,
            });
          }}
        >
          <Textarea
            rows={2}
            maxLength={1000}
            className="text-xs"
            value={instructions}
            placeholder={t("atlas.librarian_prompt_placeholder")}
            aria-label={t("atlas.organize_instructions")}
            onChange={(e) => setCustomDraft(e.target.value)}
          />
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((preset, i) => (
              <button
                key={i}
                type="button"
                onClick={() => setCustomDraft(preset)}
                className="max-w-full truncate rounded-md border bg-muted/50 px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                {preset.slice(0, 62)}…
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={saveRules}
                  onChange={(e) => setSaveRules(e.target.checked)}
                />
                {t("atlas.librarian_save_rules")}
              </label>
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={reorganizeAll}
                  onChange={(e) => setReorganizeAll(e.target.checked)}
                />
                {t("atlas.librarian_reorganize_all")}
              </label>
            </div>
            <Button
              size="sm"
              type="submit"
              className="h-7 gap-1 bg-teal-700 text-xs text-white hover:bg-teal-800"
              disabled={sending}
            >
              <Sparkles className="size-3.5" />
              {t("atlas.librarian_apply")}
            </Button>
          </div>
        </form>
      )}

      {(data.running || data.remaining > 0) && (
        <Progress value={percent} aria-label={t("atlas.librarian_progress")} />
      )}
    </div>
  );
}
