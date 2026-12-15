"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useTranslation } from "@/lib/i18n/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Compass,
  Copy,
  ExternalLink,
  FileText,
  Link2,
  Search,
  Sparkles,
  LoaderCircle,
} from "lucide-react";
import { useHotkeys } from "react-hotkeys-hook";

import { useDebounce } from "@karakeep/shared-react/hooks/use-debounce";

import AtlasCapture from "./AtlasCapture";

interface AtlasRecord {
  id: string;
  title: string;
  url: string | null;
  text: string;
  source: string;
  createdAt: string;
  why: string | null;
  observations: number;
  receiptId: string | null;
}

function Evidence({ record }: { record: AtlasRecord }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { data, isError, refetch } = useQuery({
    queryKey: [
      "atlas-history",
      record.id,
      record.receiptId,
      record.observations,
    ],
    enabled: open && !!record.receiptId,
    gcTime: 0,
    retry: false,
    queryFn: async ({
      signal,
    }): Promise<
      {
        id: string;
        source: string;
        createdAt: string;
        why: string | null;
        raw: string;
      }[]
    > => {
      const response = await fetch(`/api/atlas?history=${record.id}`, {
        signal,
        cache: "no-store",
      });
      if (!response.ok) throw new Error();
      return (await response.json()).observations;
    },
  });
  if (!record.receiptId && !record.text) return null;
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer py-1 text-xs font-medium">
        {t("atlas.evidence")}
      </summary>
      <div className="max-h-64 space-y-3 overflow-auto rounded-md bg-muted p-3">
        {!record.receiptId ? (
          <p dir="auto" className="whitespace-pre-wrap">
            {record.text}
          </p>
        ) : isError ? (
          <Button variant="outline" size="sm" onClick={() => void refetch()}>
            {t("actions.retry")}
          </Button>
        ) : !data ? (
          t("atlas.loading")
        ) : (
          data.map((item) => (
            <article key={item.id}>
              <p className="text-xs text-muted-foreground">
                {item.source} · {new Date(item.createdAt).toLocaleString()}
              </p>
              <p dir="auto" className="font-medium">
                {item.why || t("atlas.unknown")}
              </p>
              <p dir="auto" className="whitespace-pre-wrap">
                {item.raw}
              </p>
            </article>
          ))
        )}
      </div>
    </details>
  );
}

function Result({
  record,
  position,
}: {
  record: AtlasRecord;
  position?: number;
}) {
  const { t } = useTranslation();
  const [copyStatus, setCopyStatus] = useState<"copied" | "failed">();
  const url =
    record.url && /^https?:\/\//i.test(record.url) ? record.url : null;
  const Icon = url ? Link2 : FileText;
  const date = new Date(record.createdAt);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url ?? record.text);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
  }

  return (
    <li
      id={position === undefined ? undefined : "source-" + position}
      className="flex items-start gap-3 px-3 py-4 text-sm sm:px-5"
    >
      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-teal-50 text-teal-800 dark:bg-teal-950 dark:text-teal-300">
        <Icon aria-hidden className="size-[18px]" />
      </span>
      <div className="min-w-0 flex-1 space-y-1 [overflow-wrap:anywhere]">
        <h3
          className="text-base font-semibold leading-snug tracking-tight"
          dir="auto"
        >
          {position !== undefined && (
            <span className="me-1.5 text-sm text-teal-700 dark:text-teal-300">
              [{position + 1}]
            </span>
          )}
          {url ? (
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:underline"
            >
              {record.title || url}{" "}
              <ExternalLink aria-hidden className="inline size-3.5" />
            </a>
          ) : !record.receiptId ? (
            <Link
              className="hover:underline"
              href={`/dashboard/preview/${record.id}`}
            >
              {record.title}
            </Link>
          ) : (
            record.title || t("common.note")
          )}
        </h3>
        {record.why && (
          <p dir="auto" className="border-s-2 border-teal-500 ps-2">
            {record.why}
          </p>
        )}
        {url && url !== record.title && (
          <p className="truncate text-muted-foreground">{url}</p>
        )}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-xs text-muted-foreground">
          <span className="rounded-md bg-muted px-2 py-0.5 font-medium">
            {record.source}
          </span>
          <time dateTime={record.createdAt} title={date.toLocaleString()}>
            {date.toLocaleDateString(undefined, { dateStyle: "medium" })}
          </time>
          <span>{t("atlas.observations", { count: record.observations })}</span>
        </div>
        <Evidence record={record} />
        <span
          role="status"
          className="text-xs text-muted-foreground empty:hidden"
        >
          {copyStatus === "copied" && t("actions.copied")}
          {copyStatus === "failed" && t("atlas.copy_error")}
        </span>
      </div>
      <Button
        variant="ghost"
        size="icon"
        aria-label={`${t("actions.copy")}: ${record.title}`}
        onClick={copy}
        onBlur={() => setCopyStatus(undefined)}
      >
        <Copy aria-hidden className="size-4" />
      </Button>
    </li>
  );
}

export default function AtlasHome({
  userId,
  admin,
}: {
  userId: string;
  admin?: boolean;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const search = useRef<HTMLInputElement>(null);
  const [term, setTerm] = useState("");
  const [source, setSource] = useState("");
  const [limit, setLimit] = useState(4);
  const query = useDebounce(term.trim(), 250);
  const {
    data = [],
    isPending,
    isError,
    refetch,
  } = useQuery({
    queryKey: ["atlas", userId, query],
    queryFn: async ({ signal }): Promise<AtlasRecord[]> => {
      const response = await fetch(
        `/api/atlas?q=${encodeURIComponent(query)}`,
        { signal, cache: "no-store" },
      );
      if (!response.ok) throw new Error(response.statusText);
      return (await response.json()).records;
    },
    retry: false,
    networkMode: "always",
    gcTime: 0,
  });
  const { data: ai } = useQuery<{
    enabled: boolean;
    hosts: string[];
    expand: boolean;
  }>({
    queryKey: ["atlas-ai", userId],
    enabled: !!admin,
    staleTime: 15000,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const r = await fetch("/api/atlas?ask", { signal, cache: "no-store" });
      if (!r.ok) throw Error();
      return r.json();
    },
  });
  const [local, setLocal] = useState(false);
  const [working, setWorking] = useState(false);
  const [smart, setSmart] = useState<{
    records?: AtlasRecord[];
    terms?: string;
    answer?: string;
    model?: string;
    host?: string;
    fallback?: boolean;
    blocked?: boolean;
    error?: boolean;
  }>();
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  function cancel() {
    current.current?.abort();
    current.current = null;
    setWorking(false);
    setSmart(undefined);
  }
  async function ask() {
    if (!term.trim() || !ai?.enabled || local || working) return;
    cancel();
    const ctrl = new AbortController();
    current.current = ctrl;
    setWorking(true);
    try {
      const r = await fetch("/api/atlas?ask", {
        method: "POST",
        signal: ctrl.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: term.trim(), source }),
      });
      if (!r.ok) throw Error();
      const reply = await r.json();
      if (!ctrl.signal.aborted) setSmart(reply);
    } catch {
      if (!ctrl.signal.aborted) setSmart({ error: true });
    } finally {
      if (current.current === ctrl) {
        current.current = null;
        setWorking(false);
      }
    }
  }
  const loading = isPending || term.trim() !== query;
  const evidence = smart?.records ?? [];
  const combined = [
    ...evidence,
    ...data.filter((r) => !evidence.some((e) => e.id === r.id)),
  ];
  const sources = [...new Set(combined.map((record) => record.source))];
  const selected = sources.includes(source) ? source : "";
  const results = selected
    ? combined.filter((record) => record.source === selected)
    : combined;

  useHotkeys(
    "mod+k",
    () => {
      search.current?.focus();
      search.current?.select();
    },
    { preventDefault: true, enableOnFormTags: ["INPUT"] },
  );

  function changeTerm(value: string) {
    cancel();
    setTerm(value);
    setSource("");
    setLimit(value.trim() ? 10 : 4);
  }

  return (
    <section className="space-y-4 pb-2" aria-label="DenAtlas">
      <div className="space-y-4 rounded-2xl border border-teal-700/15 bg-gradient-to-br from-teal-50 via-background to-background p-4 dark:from-teal-950/50 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1
            id="atlas-title"
            className="flex items-center gap-2 text-2xl font-semibold tracking-tight"
          >
            <Compass
              aria-hidden
              className="size-6 text-teal-700 dark:text-teal-400"
            />{" "}
            {t("atlas.heading")}
          </h1>
          {admin && (
            <Link
              href="/admin/setup"
              className="text-sm font-medium text-teal-800 hover:underline dark:text-teal-300"
            >
              {t("atlas.setup")}
            </Link>
          )}
        </div>
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2">
          <Input
            id="atlas-recall"
            ref={search}
            maxLength={512}
            onKeyDown={(event) => {
              if (event.key === "Escape") cancel();
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void ask();
              }
            }}
            type="search"
            className="h-12 rounded-xl bg-background shadow-sm sm:pe-24 md:text-base"
            placeholder={t("atlas.search")}
            aria-label={t("atlas.search")}
            aria-keyshortcuts="Control+k Meta+k"
            value={term}
            onChange={(event) => changeTerm(event.target.value)}
            startIcon={
              <Search aria-hidden className="size-4 text-muted-foreground" />
            }
            endIcon={
              <kbd className="pointer-events-none hidden text-xs text-muted-foreground sm:inline">
                ⌘ / Ctrl K
              </kbd>
            }
          />
          <AtlasCapture
            userId={userId}
            onChange={() => {
              changeTerm("");
              void client.invalidateQueries({ queryKey: ["atlas", userId] });
            }}
          />
        </div>
        {admin && ai && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {ai.enabled ? (
              <>
                <Button
                  size="sm"
                  type="button"
                  className="rounded-lg bg-teal-700 text-white hover:bg-teal-800"
                  disabled={!term.trim() || local}
                  onClick={() => (working ? cancel() : void ask())}
                >
                  {working ? (
                    <LoaderCircle className="size-4 animate-spin" />
                  ) : (
                    <Sparkles className="size-4" />
                  )}
                  {working ? t("atlas.stop") : t("atlas.ask_ai")}
                </Button>
                <button
                  type="button"
                  className="rounded-lg border bg-background px-3 py-2 font-medium aria-pressed:bg-muted"
                  aria-pressed={local}
                  onClick={() => {
                    cancel();
                    setLocal(!local);
                  }}
                >
                  {local ? "✓ " : ""}
                  {t("atlas.local_mode")}
                </button>
                {!local && (
                  <span className="text-muted-foreground">
                    {t("atlas.ask_hint")}
                  </span>
                )}
                {!local && term.trim() && (
                  <p className="basis-full break-words text-muted-foreground">
                    {t("atlas.privacy", { hosts: ai.hosts.join(" → ") })}
                  </p>
                )}
              </>
            ) : (
              <Link
                className="inline-flex items-center gap-2 font-medium text-teal-800 dark:text-teal-300"
                href="/admin/setup"
              >
                <Sparkles className="size-4" />
                {t("atlas.ask_setup")}
              </Link>
            )}
          </div>
        )}
        {(working || smart) && (
          <article
            className="space-y-3 rounded-xl border border-teal-600/25 bg-background p-4 text-sm shadow-sm"
            role="status"
          >
            <div className="flex flex-wrap items-center gap-2 font-medium">
              <Sparkles className="size-4 text-teal-600" />
              {working ? t("atlas.thinking") : t("atlas.answer")}
              {smart?.model && (
                <span className="break-all text-xs font-normal text-muted-foreground">
                  {smart.fallback ? t("atlas.backup_used") + " · " : ""}
                  {smart.host} · {smart.model}
                </span>
              )}
            </div>
            {smart && (
              <p
                className="whitespace-pre-wrap leading-relaxed [overflow-wrap:anywhere]"
                dir="auto"
              >
                {smart.answer ??
                  t(
                    smart.blocked
                      ? "atlas.blocked"
                      : smart.error
                        ? "atlas.query_error"
                        : evidence.length
                          ? "atlas.unavailable"
                          : "atlas.ask_not_found",
                  )}
              </p>
            )}
            {smart?.terms && (
              <div className="text-xs text-muted-foreground">
                {t("atlas.related")} · {smart.terms}
              </div>
            )}
            {!!evidence.length && (
              <div className="flex flex-wrap gap-2">
                {evidence.map((item, i) => (
                  <button
                    key={item.id}
                    className="max-w-full truncate rounded-md border bg-muted/50 px-2.5 py-1.5 text-xs hover:bg-muted"
                    onClick={() =>
                      document
                        .getElementById("source-" + i)
                        ?.scrollIntoView({ block: "center" })
                    }
                  >
                    [{i + 1}] {item.title}
                  </button>
                ))}
              </div>
            )}
          </article>
        )}
      </div>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-semibold tracking-tight">
          {query ? t("atlas.results") : t("atlas.recent")}
        </h2>
        {sources.length > 1 && (
          <select
            className="max-w-[50%] rounded-md border bg-background p-2 text-xs"
            aria-label={t("common.source")}
            value={selected}
            onChange={(event) => {
              cancel();
              setSource(event.target.value);
            }}
          >
            <option value="">{t("atlas.sources")}</option>
            {sources.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        )}
      </div>
      <div role="status" className="text-sm text-muted-foreground empty:hidden">
        {loading ? (
          t("atlas.loading")
        ) : isError ? (
          <>
            {t("atlas.load_error")}{" "}
            <Button variant="outline" size="sm" onClick={() => void refetch()}>
              {t("actions.retry")}
            </Button>
          </>
        ) : (
          !results.length && (query ? t("atlas.no_matches") : t("atlas.empty"))
        )}
      </div>
      {!loading && results.length > 0 && (
        <ul className="divide-y overflow-hidden rounded-2xl border bg-background shadow-sm">
          {results
            .slice(0, Math.max(limit, evidence.length))
            .map((record, i) => (
              <Result
                key={record.id}
                record={record}
                position={i < evidence.length ? i : undefined}
              />
            ))}
        </ul>
      )}
      {!loading && results.length > Math.max(limit, evidence.length) && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => setLimit(limit + 10)}
        >
          {t("atlas.more")}
        </Button>
      )}
    </section>
  );
}
