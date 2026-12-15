"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useTranslation } from "@/lib/i18n/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bot,
  CircleAlert,
  LoaderCircle,
  Pause,
  RotateCcw,
  Sparkles,
  Tags,
} from "lucide-react";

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
  hasModels: boolean;
}

/** Status strip for the background AI librarian. */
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
  const { data } = useQuery<Status>({
    queryKey: ["atlas-librarian", userId],
    retry: false,
    gcTime: 0,
    refetchInterval: (query) => (query.state.data?.running ? 2500 : 30000),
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
    const marker = data.processed + data.merged + (data.running ? 0 : 1e9);
    if (marker !== seen.current) {
      if (seen.current) onProgress();
      seen.current = marker;
    }
  }, [data, onProgress]);

  async function act(action: "start" | "stop" | "tidy" | "retry") {
    setSending(true);
    try {
      const r = await fetch("/api/atlas?librarian", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      });
      if (r.ok)
        client.setQueryData(["atlas-librarian", userId], {
          ...data,
          ...(await r.json()),
        });
    } finally {
      setSending(false);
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
  if (!data.total) return null;

  const percent = data.total
    ? Math.round(((data.total - data.remaining) / data.total) * 100)
    : 100;

  return (
    <div className="space-y-2 rounded-xl border bg-background/80 px-3 py-2.5 text-xs shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2" role="status">
          {data.running ? (
            <LoaderCircle className="size-4 shrink-0 animate-spin text-teal-700 dark:text-teal-400" />
          ) : data.error ? (
            <CircleAlert className="size-4 shrink-0 text-amber-600" />
          ) : (
            <Bot className="size-4 shrink-0 text-teal-700 dark:text-teal-400" />
          )}
          <span className="font-medium">
            {data.running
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
      {(data.running || data.remaining > 0) && (
        <Progress value={percent} aria-label={t("atlas.librarian_progress")} />
      )}
    </div>
  );
}
