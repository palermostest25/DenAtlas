"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useTranslation } from "@/lib/i18n/client";
import type { CountAnswer, OpinionReply } from "@/server/atlasConverse";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Compass,
  Copy,
  Database,
  ExternalLink,
  FileText,
  LayoutList,
  Link2,
  LoaderCircle,
  Pencil,
  PanelBottomOpen,
  Search,
  SlidersHorizontal,
  Sparkles,
  Table2,
  X,
} from "lucide-react";
import Markdown from "react-markdown";
import { useHotkeys } from "react-hotkeys-hook";
import remarkGfm from "remark-gfm";

import type { CountPlan } from "@karakeep/db/atlasCount";
import type { ProjectView } from "@karakeep/db/atlasProjects";
import { useDebounce } from "@karakeep/shared-react/hooks/use-debounce";

import AtlasCapture from "./AtlasCapture";
import { atlasRequest, AtlasRequestError } from "./atlasClient";
import AtlasCount from "./AtlasCount";
import AtlasImport from "./AtlasImport";
import AtlasItem from "./AtlasItem";
import AtlasLibrarian from "./AtlasLibrarian";
import AtlasSaid from "./AtlasSaid";
import { VerdictChip } from "./AtlasTake";

const KINDS = [
  "service",
  "tool",
  "server",
  "bookmark",
  "link",
  "note",
  "file",
  "project",
  "reference",
  "task",
  "media",
  "account",
  "person",
  "other",
] as const;

const OPINIONS = [
  "love",
  "like",
  "meh",
  "dislike",
  "none",
  "noted",
  "changed",
] as const;

interface AtlasRecord extends Partial<ProjectView> {
  id: string;
  evidenceId: number | null;
  title: string;
  url: string | null;
  text: string;
  source: string;
  createdAt: string;
  why: string | null;
  observations: number;
  receiptId: string | null;
  kind: string;
  summary: string;
  tags: string[];
  facts: Record<string, string>;
  keywords: string;
  status: string;
  aiModel: string | null;
}

interface Catalog {
  totalAtlas: number;
  totalBookmarks: number;
  totalRecords: number;
  indexedCount: number;
  rawCount: number;
  kinds: { name: string; count: number }[];
  tags: { name: string; count: number }[];
  sources: { name: string; count: number }[];
  factKeys: { name: string; count: number }[];
}

interface QueryPlan {
  terms: string[];
  kinds: string[];
  tags: string[];
  sources: string[];
  factKey: string;
  factValue: string;
  intent: string;
}

interface SearchReply {
  kind?: "recall";
  records?: AtlasRecord[];
  terms?: string;
  plan?: QueryPlan | null;
  dbStats?: DbStats;
  answer?: string;
  todo?: "added" | "completed" | "unclear" | "not_found";
  model?: string;
  host?: string;
  fallback?: boolean;
  blocked?: boolean;
  error?: boolean;
}
type Reply = SearchReply | CountAnswer;

/** What the last answer listed, so "the second one" stays the same one. */
interface Context {
  prior?: string;
  shown?: string[];
}

interface DbStats {
  totalInDb: number;
  matchedInDb: number;
  sentToAi: number;
  sentBytes: number;
  compact: boolean;
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function factsToLines(facts: Record<string, string>) {
  return Object.entries(facts)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}

function linesToFacts(text: string) {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const idx = line.indexOf(":");
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key && val) out[key] = val;
  }
  return out;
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

function RecordEditor({
  record,
  onSaved,
  onClose,
}: {
  record: AtlasRecord;
  onSaved: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [kind, setKind] = useState(record.kind);
  const [title, setTitle] = useState(record.title);
  const [summary, setSummary] = useState(record.summary);
  const [tagsText, setTagsText] = useState(record.tags.join(", "));
  const [factsText, setFactsText] = useState(factsToLines(record.facts));
  const [keywords, setKeywords] = useState(record.keywords);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!record.evidenceId || saving) return;
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/atlas", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          evidenceId: record.evidenceId,
          kind,
          title: title.trim() || record.title,
          summary: summary.trim(),
          tags: tagsText
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          facts: linesToFacts(factsText),
          keywords: keywords.trim(),
        }),
      });
      if (!res.ok) throw new Error();
      onSaved();
      onClose();
    } catch {
      setError(t("atlas.save_error"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={(e) => void save(e)}
      className="mt-2 space-y-2.5 rounded-xl border bg-muted/30 p-3 text-xs"
    >
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="grid gap-1 font-medium">
          {t("atlas.record_kind")}
          <select
            className="rounded-md border bg-background px-2 py-1.5 text-xs"
            value={kind}
            onChange={(e) => setKind(e.target.value)}
            disabled={saving}
          >
            {KINDS.filter((k) => k !== "bookmark").map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 font-medium sm:col-span-2">
          {t("atlas.record_title")}
          <Input
            className="h-8 text-xs"
            value={title}
            maxLength={160}
            onChange={(e) => setTitle(e.target.value)}
            disabled={saving}
          />
        </label>
      </div>
      <label className="grid gap-1 font-medium">
        {t("atlas.record_summary")}
        <Textarea
          rows={2}
          className="text-xs"
          value={summary}
          maxLength={600}
          onChange={(e) => setSummary(e.target.value)}
          disabled={saving}
        />
      </label>
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="grid gap-1 font-medium">
          {t("atlas.record_tags")}
          <Input
            className="h-8 text-xs"
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            disabled={saving}
          />
        </label>
        <label className="grid gap-1 font-medium">
          {t("atlas.record_keywords")}
          <Input
            className="h-8 text-xs"
            value={keywords}
            maxLength={400}
            onChange={(e) => setKeywords(e.target.value)}
            disabled={saving}
          />
        </label>
      </div>
      <label className="grid gap-1 font-medium">
        {t("atlas.record_facts")}
        <Textarea
          rows={2}
          className="font-mono text-xs"
          value={factsText}
          onChange={(e) => setFactsText(e.target.value)}
          placeholder="host: 192.168.1.10"
          disabled={saving}
        />
      </label>
      {error && <p className="text-destructive">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" type="submit" disabled={saving}>
          {saving && <LoaderCircle className="size-3.5 animate-spin" />}
          {t("atlas.save_record")}
        </Button>
        <Button
          size="sm"
          type="button"
          variant="ghost"
          disabled={saving}
          onClick={onClose}
        >
          {t("actions.cancel")}
        </Button>
      </div>
    </form>
  );
}

function Result({
  record,
  position,
  canOrganize,
  organizingId,
  onOrganize,
  onSelectTag,
  onSelectKind,
  onSelectFactKey,
  onUpdated,
  open,
  onOpen,
  onFind,
}: {
  record: AtlasRecord;
  position?: number;
  canOrganize: boolean;
  organizingId: number | null;
  onOrganize: (evidenceId: number) => void;
  onSelectTag: (tag: string) => void;
  onSelectKind: (kind: string) => void;
  onSelectFactKey: (key: string) => void;
  onUpdated: () => void;
  /** Whether its details are open. Then "this one" is about it. */
  open: boolean;
  onOpen: (open: boolean) => void;
  onFind: (title: string) => void;
}) {
  const { t } = useTranslation();
  const [copyStatus, setCopyStatus] = useState<"copied" | "failed">();
  const [editing, setEditing] = useState(false);
  const url =
    record.url && /^https?:\/\//i.test(record.url) ? record.url : null;
  const Icon = url ? Link2 : FileText;
  const date = new Date(record.createdAt);
  const facts = Object.entries(record.facts);
  const busy = record.evidenceId !== null && organizingId === record.evidenceId;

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
      className="space-y-3 px-3 py-4 text-sm sm:px-5"
    >
      <div className="flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-teal-50 text-teal-800 dark:bg-teal-950 dark:text-teal-300">
          <Icon aria-hidden className="size-[18px]" />
        </span>
        <div className="min-w-0 flex-1 space-y-1.5 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-center gap-2">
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
            <button
              type="button"
              onClick={() => onSelectKind(record.kind)}
              className="rounded-md bg-teal-50 px-2 py-0.5 text-xs font-medium capitalize text-teal-800 hover:bg-teal-100 dark:bg-teal-950/80 dark:text-teal-300 dark:hover:bg-teal-900"
            >
              {record.kind}
            </button>
            {record.status === "indexed" && (
              <span
                title={record.aiModel ?? undefined}
                className="inline-flex items-center gap-1 rounded-md border border-teal-700/20 px-1.5 py-0.5 text-[11px] text-teal-800 dark:text-teal-300"
              >
                <Sparkles className="size-3" />
                {t("atlas.status_indexed")}
              </span>
            )}
            {record.status === "edited" && (
              <span className="rounded-md border px-1.5 py-0.5 text-[11px] text-muted-foreground">
                {t("atlas.status_edited")}
              </span>
            )}
            {record.verdict && <VerdictChip verdict={record.verdict} />}
          </div>
          {record.summary && (
            <p dir="auto" className="text-sm text-muted-foreground">
              {record.summary}
            </p>
          )}
          {!!record.words?.length && (
            <p dir="auto">
              <q>{record.words[0]}</q>
            </p>
          )}
          {record.why && (
            <p dir="auto" className="border-s-2 border-teal-500 ps-2">
              {record.why}
            </p>
          )}
          {url && url !== record.title && (
            <p className="truncate text-xs text-muted-foreground">{url}</p>
          )}
          {(record.tags.length > 0 || facts.length > 0) && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-xs">
              {record.tags.map((tag) => (
                <button
                  type="button"
                  key={tag}
                  onClick={() => onSelectTag(tag)}
                  className="rounded-md bg-muted px-2 py-0.5 font-medium text-foreground/80 hover:bg-muted/80 hover:text-foreground"
                >
                  #{tag}
                </button>
              ))}
              {facts.map(([k, v]) => (
                <button
                  type="button"
                  key={k}
                  onClick={() => onSelectFactKey(k)}
                  className="rounded-md border bg-background px-2 py-0.5 text-left text-muted-foreground hover:bg-muted/50"
                >
                  <span className="font-medium text-foreground">{k}:</span> {v}
                </button>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 text-xs text-muted-foreground">
            <span className="rounded-md bg-muted px-2 py-0.5 font-medium">
              {record.source}
            </span>
            <time dateTime={record.createdAt} title={date.toLocaleString()}>
              {date.toLocaleDateString(undefined, { dateStyle: "medium" })}
            </time>
            <span>
              {(record.sources?.length ?? 0) > 1
                ? t("atlas.item.sources", { count: record.sources!.length })
                : t("atlas.observations", { count: record.observations })}
            </span>
          </div>
          {record.evidenceId !== null && (
            <button
              type="button"
              aria-expanded={open}
              onClick={() => onOpen(!open)}
              className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium hover:bg-muted"
            >
              <PanelBottomOpen aria-hidden className="size-3.5" />
              {t(open ? "atlas.item.hide" : "atlas.item.show")}
            </button>
          )}
          {editing && record.evidenceId !== null && (
            <RecordEditor
              record={record}
              onSaved={onUpdated}
              onClose={() => setEditing(false)}
            />
          )}
          <Evidence record={record} />
          <span
            role="status"
            className="text-xs text-muted-foreground empty:hidden"
          >
            {copyStatus === "copied" && t("actions.copied")}
            {copyStatus === "failed" && t("atlas.copy_error")}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {canOrganize && record.evidenceId !== null && (
            <Button
              variant="ghost"
              size="icon"
              disabled={organizingId !== null}
              aria-label={`${t("atlas.organize_one")}: ${record.title}`}
              title={t("atlas.organize_one")}
              onClick={() => onOrganize(record.evidenceId!)}
            >
              {busy ? (
                <LoaderCircle aria-hidden className="size-4 animate-spin" />
              ) : (
                <Sparkles aria-hidden className="size-4" />
              )}
            </Button>
          )}
          {record.evidenceId !== null && (
            <Button
              variant="ghost"
              size="icon"
              aria-label={`${t("atlas.edit_record")}: ${record.title}`}
              title={t("atlas.edit_record")}
              onClick={() => setEditing(!editing)}
            >
              <Pencil aria-hidden className="size-4" />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            aria-label={`${t("actions.copy")}: ${record.title}`}
            onClick={copy}
            onBlur={() => setCopyStatus(undefined)}
          >
            <Copy aria-hidden className="size-4" />
          </Button>
        </div>
      </div>
      {open && record.evidenceId !== null && (
        <AtlasItem id={record.id} onChanged={onUpdated} onFind={onFind} />
      )}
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
  // Only fills in the box. A link must not be able to ask for anything itself.
  const linked = useSearchParams().get("q")?.trim().slice(0, 512) ?? "";
  const [term, setTerm] = useState(linked);
  const [source, setSource] = useState("");
  const [kind, setKind] = useState("");
  const [tag, setTag] = useState("");
  const [factKey, setFactKey] = useState("");
  const [status, setStatus] = useState("");
  const [opinion, setOpinion] = useState("");
  const [openId, setOpenId] = useState<string>();
  const [sort, setSort] = useState("relevance");
  const [view, setView] = useState<"cards" | "table">("cards");
  const [editingTableId, setEditingTableId] = useState<number | null>(null);
  const [limit, setLimit] = useState(linked ? 20 : 8);
  const [moreFilters, setMoreFilters] = useState(false);
  const [organizingId, setOrganizingId] = useState<number | null>(null);
  const [dbNotice, setDbNotice] = useState("");
  const query = useDebounce(term.trim(), 250);

  const hasFilters = Boolean(
    kind || tag || source || factKey || status || opinion,
  );

  const { data: catalog } = useQuery<Catalog>({
    queryKey: ["atlas-catalog", userId],
    staleTime: 10000,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const res = await fetch("/api/atlas?catalog", {
        signal,
        cache: "no-store",
      });
      if (!res.ok) throw new Error(res.statusText);
      return res.json();
    },
  });

  const {
    data = [],
    isPending,
    isError,
    refetch,
  } = useQuery({
    queryKey: [
      "atlas",
      userId,
      query,
      kind,
      tag,
      source,
      factKey,
      status,
      opinion,
      sort,
    ],
    queryFn: async ({ signal }): Promise<AtlasRecord[]> => {
      const params = new URLSearchParams();
      if (query) params.set("q", query);
      if (kind) params.set("kind", kind);
      if (tag) params.set("tag", tag);
      if (source) params.set("source", source);
      if (factKey) params.set("factKey", factKey);
      if (status) params.set("status", status);
      if (opinion) params.set("opinion", opinion);
      if (sort !== "relevance") params.set("sort", sort);
      params.set("limit", "60");
      const response = await fetch(`/api/atlas?${params.toString()}`, {
        signal,
        cache: "no-store",
      });
      if (!response.ok) throw new Error(response.statusText);
      return (await response.json()).records;
    },
    retry: false,
    networkMode: "always",
    gcTime: 0,
  });

  const { data: ai } = useQuery<{
    enabled: boolean;
    ingest: boolean;
    hasModels: boolean;
    hosts: string[];
    expand: boolean;
    todos?: boolean;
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
  const [reply, setReply] = useState<Reply>();
  const [context, setContext] = useState<Context>({});
  const [said, setSaid] = useState<OpinionReply>();
  const count = reply?.kind === "count" ? reply : undefined;
  const smart = reply?.kind === "count" ? undefined : reply;
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);

  const refreshAll = useCallback(() => {
    void client.invalidateQueries({ queryKey: ["atlas", userId] });
    void client.invalidateQueries({ queryKey: ["atlas-catalog", userId] });
    void client.invalidateQueries({ queryKey: ["atlas-librarian", userId] });
  }, [client, userId]);

  function cancel() {
    current.current?.abort();
    current.current = null;
    setWorking(false);
    setReply(undefined);
    setSaid(undefined);
  }

  /** Runs one request at a time, and forgets it when something else starts. */
  async function run<T>(
    request: (signal: AbortSignal) => Promise<T>,
    onDone: (value: T) => void,
    onFail: (error: unknown) => void,
  ) {
    current.current?.abort();
    const ctrl = new AbortController();
    current.current = ctrl;
    setWorking(true);
    try {
      const value = await request(ctrl.signal);
      if (!ctrl.signal.aborted) onDone(value);
    } catch (error) {
      if (!ctrl.signal.aborted) onFail(error);
    } finally {
      if (current.current === ctrl) {
        current.current = null;
        setWorking(false);
      }
    }
  }

  function showCount(answer: CountAnswer, keep?: string[]) {
    const items = answer.items.map((row) => row.item);
    const shown = keep
      ? [...keep, ...items.filter((item) => !keep.includes(item))]
      : items;
    setReply(answer);
    setContext({ prior: answer.id ?? undefined, shown });
  }

  async function ask() {
    const question = term.trim();
    if (!question || working) return;
    setSaid(undefined);
    await run(
      (signal) =>
        atlasRequest<Reply | OpinionReply>(
          "ask",
          {
            question,
            source,
            kind,
            tag,
            factKey,
            local: local || !ai?.enabled,
            requestId: crypto.randomUUID(),
            prior: context.prior,
            // Without an earlier answer, it's about the results on screen.
            shown: (
              context.shown ?? results.slice(0, visibleCount).map((r) => r.id)
            ).slice(0, 200),
            selected: openId,
          },
          signal,
        ),
      (answer) => {
        if (answer.kind === "count") return showCount(answer);
        if (answer.kind === "opinion") {
          setSaid(answer);
          if (!count) setReply(undefined);
          if (answer.saved) catchUp();
          return;
        }
        setReply(answer);
        if (answer.records)
          setContext({ shown: answer.records.map((record) => record.id) });
      },
      (error) =>
        setReply(
          // Nothing here answers it without an AI, so the matches have to do.
          error instanceof AtlasRequestError && error.status === 409
            ? undefined
            : { error: true },
        ),
    );
  }

  /** Counts again with a changed question, or to catch up with a change. */
  async function recount(plan: CountPlan, keep?: string[]) {
    await run(
      (signal) =>
        atlasRequest<CountAnswer>(
          `count&plan=${encodeURIComponent(JSON.stringify(plan))}`,
          undefined,
          signal,
        ),
      (answer) => showCount(answer, keep),
      () => setReply({ error: true }),
    );
  }

  /** After something changed, with the list keeping the order it had. */
  function catchUp() {
    refreshAll();
    if (count) void recount(count.plan, context.shown);
  }

  const find = (title: string) => {
    changeTerm(title);
    search.current?.focus();
    search.current?.scrollIntoView({ block: "center" });
  };

  async function organizeOne(evidenceId: number) {
    if (organizingId !== null) return;
    setOrganizingId(evidenceId);
    setDbNotice("");
    try {
      const res = await fetch("/api/atlas?organize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ evidenceId }),
      });
      if (!res.ok) throw new Error();
      const result = await res.json();
      if (result.status === "indexed" && result.model) {
        setDbNotice(t("atlas.organized_by", { model: result.model }));
      } else if (result.status === "local") {
        setDbNotice(t("atlas.saved_local"));
      } else {
        setDbNotice(t("atlas.organize_error"));
      }
      refreshAll();
    } catch {
      setDbNotice(t("atlas.organize_error"));
    } finally {
      setOrganizingId(null);
    }
  }

  function clearFilters() {
    cancel();
    setKind("");
    setTag("");
    setSource("");
    setFactKey("");
    setStatus("");
    setOpinion("");
    setSort("relevance");
  }

  const showFilterRow =
    moreFilters ||
    Boolean(tag || source || factKey || status || opinion) ||
    sort !== "relevance";
  const loading = isPending || term.trim() !== query;
  const evidence = smart?.records ?? [];
  const combined = [
    ...evidence,
    ...data.filter((r) => !evidence.some((e) => e.id === r.id)),
  ];
  const results = combined;
  const visibleCount = Math.max(
    hasFilters || view === "table" ? Math.max(limit, 15) : limit,
    evidence.length,
  );
  const canOrganize = Boolean(admin && ai?.hasModels);

  useHotkeys(
    "mod+k",
    () => {
      search.current?.focus();
      search.current?.select();
    },
    { preventDefault: true, enableOnFormTags: ["INPUT"] },
  );

  function changeTerm(value: string) {
    // A count stays while a follow-up to it is typed.
    if (!count || !value) cancel();
    if (!value) setContext({});
    setTerm(value);
    setLimit(value.trim() ? 20 : 8);
  }

  const selectCls =
    "max-w-full rounded-md border bg-background px-2.5 py-1.5 text-xs";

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
        <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-start gap-2">
          <Input
            id="atlas-recall"
            ref={search}
            maxLength={512}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                cancel();
                setContext({});
              }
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
          <AtlasImport admin={admin} onImported={refreshAll} />
          <AtlasCapture
            userId={userId}
            aiAvailable={canOrganize}
            aiIngestDefault={ai?.ingest}
            todos={ai?.todos}
            onChange={() => {
              changeTerm("");
              refreshAll();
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
                  disabled={!term.trim()}
                  onClick={() => (working ? cancel() : void ask())}
                >
                  {working ? (
                    <LoaderCircle className="size-4 animate-spin" />
                  ) : (
                    <Sparkles className="size-4" />
                  )}
                  {t(
                    working
                      ? "atlas.stop"
                      : local
                        ? "atlas.ask_local"
                        : "atlas.ask_ai",
                  )}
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
                    {t(ai.todos ? "atlas.ask_hint_todos" : "atlas.ask_hint")}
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
        {said && (
          <AtlasSaid
            key={said.draft?.requestId ?? said.saved?.requestId}
            reply={said}
            onReply={setSaid}
            onChanged={catchUp}
          />
        )}
        {count && (
          <article
            aria-label={t("atlas.answer")}
            className="rounded-xl border border-teal-600/25 bg-background p-4 text-sm shadow-sm"
          >
            <AtlasCount
              // Paging starts over with another question.
              key={JSON.stringify(count.plan)}
              answer={count}
              shown={context.shown ?? []}
              busy={working}
              onPlan={(plan) => void recount(plan)}
              onChanged={catchUp}
              onFind={find}
            />
          </article>
        )}
        {((working && !count) || smart) && (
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
              <div
                className="prose prose-sm max-w-none leading-relaxed text-foreground [overflow-wrap:anywhere] dark:prose-invert"
                dir="auto"
              >
                {/* Answers quote saved content, which mustn't load anything. */}
                <Markdown
                  remarkPlugins={[remarkGfm]}
                  disallowedElements={["img"]}
                  components={{
                    a: ({ children, href }) => (
                      <a href={href} target="_blank" rel="noopener noreferrer">
                        {children}
                      </a>
                    ),
                  }}
                >
                  {smart.answer ??
                    t(
                      smart.todo
                        ? (`atlas.todo_${smart.todo}` as const)
                        : smart.blocked
                          ? "atlas.blocked"
                          : smart.error
                            ? "atlas.query_error"
                            : evidence.length
                              ? "atlas.unavailable"
                              : "atlas.ask_not_found",
                    )}
                </Markdown>
              </div>
            )}
            {smart?.dbStats && (
              <div className="flex items-start gap-1.5 text-xs text-muted-foreground">
                <Database className="mt-0.5 size-3.5 shrink-0 text-teal-700 dark:text-teal-400" />
                <span>
                  {t("atlas.db_stats", {
                    total: smart.dbStats.totalInDb,
                    matched: smart.dbStats.matchedInDb,
                    sent: smart.dbStats.sentToAi,
                    size:
                      formatBytes(smart.dbStats.sentBytes) +
                      (smart.dbStats.compact
                        ? ` · ${t("atlas.db_compact")}`
                        : ""),
                  })}
                </span>
              </div>
            )}
            {smart?.plan &&
              (smart.plan.kinds.length > 0 ||
                smart.plan.tags.length > 0 ||
                smart.plan.sources.length > 0 ||
                smart.plan.factKey ||
                smart.terms) && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                  <span>{t("atlas.db_plan")}:</span>
                  {smart.plan.kinds.map((k) => (
                    <span
                      key={"k:" + k}
                      className="rounded bg-muted px-1.5 py-0.5 text-foreground"
                    >
                      type:{k}
                    </span>
                  ))}
                  {smart.plan.tags.map((tg) => (
                    <span
                      key={"t:" + tg}
                      className="rounded bg-muted px-1.5 py-0.5 text-foreground"
                    >
                      #{tg}
                    </span>
                  ))}
                  {smart.plan.factKey && (
                    <span className="rounded bg-muted px-1.5 py-0.5 text-foreground">
                      {smart.plan.factKey}
                      {smart.plan.factValue ? `=${smart.plan.factValue}` : ""}
                    </span>
                  )}
                  {smart.terms && (
                    <span className="rounded bg-muted px-1.5 py-0.5">
                      {smart.terms}
                    </span>
                  )}
                </div>
              )}
            {!smart?.plan && smart?.terms && (
              <div className="text-xs text-muted-foreground">
                {t("atlas.related")} · {smart.terms}
              </div>
            )}
            {!!evidence.length && (
              <div className="flex flex-wrap gap-2">
                {evidence.map((item, i) => {
                  if (smart?.answer && !smart.answer.includes(`[${i + 1}]`))
                    return null;
                  const directUrl =
                    item.url && /^https?:\/\//i.test(item.url)
                      ? item.url
                      : null;
                  let hostLabel = "";
                  if (directUrl) {
                    try {
                      hostLabel = new URL(directUrl).host;
                    } catch {
                      hostLabel = "";
                    }
                  }
                  return directUrl ? (
                    <a
                      key={item.id}
                      href={directUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-teal-700/25 bg-teal-50/60 px-2.5 py-1.5 text-xs font-medium text-teal-950 hover:bg-teal-100/80 dark:border-teal-500/30 dark:bg-teal-950/50 dark:text-teal-100 dark:hover:bg-teal-900/60"
                    >
                      <span className="truncate">
                        [{i + 1}] {item.title}
                        {hostLabel ? ` · ${hostLabel}` : ""}
                      </span>
                      <ExternalLink aria-hidden className="size-3 shrink-0" />
                    </a>
                  ) : (
                    <button
                      type="button"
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
                  );
                })}
              </div>
            )}
          </article>
        )}
        {admin && <AtlasLibrarian userId={userId} onProgress={refreshAll} />}
      </div>

      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold tracking-tight">
              {query || hasFilters ? t("atlas.results") : t("atlas.recent")}
            </h2>
            {catalog && catalog.totalRecords > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full border bg-background px-2.5 py-0.5 text-xs text-muted-foreground">
                <Database className="size-3 text-teal-700 dark:text-teal-400" />
                {t("atlas.db_summary", {
                  total: catalog.totalRecords,
                  indexed: catalog.indexedCount,
                  raw: catalog.rawCount,
                })}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(results.length > 0 || (catalog?.totalRecords ?? 0) > 0) && (
              <div
                className="inline-flex rounded-lg border bg-background p-0.5 text-xs"
                role="group"
              >
                <button
                  type="button"
                  aria-pressed={view === "cards"}
                  onClick={() => setView("cards")}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
                >
                  <LayoutList className="size-3.5" />
                  {t("atlas.view_cards")}
                </button>
                <button
                  type="button"
                  aria-pressed={view === "table"}
                  onClick={() => setView("table")}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
                >
                  <Table2 className="size-3.5" />
                  {t("atlas.view_table")}
                </button>
              </div>
            )}
          </div>
        </div>

        {catalog && catalog.totalRecords > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {[{ name: "", count: catalog.totalRecords }, ...catalog.kinds].map(
              (k) => (
                <button
                  key={k.name || "all"}
                  type="button"
                  aria-pressed={kind === k.name}
                  onClick={() => {
                    cancel();
                    setKind(k.name);
                  }}
                  className="rounded-full border bg-background px-3 py-1 text-xs font-medium capitalize text-muted-foreground hover:bg-muted aria-pressed:border-teal-700 aria-pressed:bg-teal-700 aria-pressed:text-white dark:aria-pressed:border-teal-500 dark:aria-pressed:bg-teal-600"
                >
                  {k.name ? k.name : t("atlas.all_types")}{" "}
                  <span className="opacity-70">{k.count}</span>
                </button>
              ),
            )}
            <button
              type="button"
              aria-expanded={showFilterRow}
              onClick={() => setMoreFilters(!moreFilters)}
              className="inline-flex items-center gap-1 rounded-full border border-dashed px-3 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <SlidersHorizontal className="size-3" />
              {t("atlas.more_filters")}
            </button>
          </div>
        )}

        {catalog && catalog.totalRecords > 0 && showFilterRow && (
          <div className="flex flex-wrap items-center gap-2">
            {(catalog.tags.length > 0 || tag) && (
              <select
                className={selectCls}
                aria-label={t("atlas.col_tags")}
                value={tag}
                onChange={(e) => {
                  cancel();
                  setTag(e.target.value);
                }}
              >
                <option value="">{t("atlas.all_tags")}</option>
                {catalog.tags.map((tg) => (
                  <option key={tg.name} value={tg.name}>
                    #{tg.name} ({tg.count})
                  </option>
                ))}
              </select>
            )}
            {(catalog.sources.length > 1 || source) && (
              <select
                className={selectCls}
                aria-label={t("common.source")}
                value={source}
                onChange={(e) => {
                  cancel();
                  setSource(e.target.value);
                }}
              >
                <option value="">{t("atlas.sources")}</option>
                {catalog.sources.map((s) => (
                  <option key={s.name} value={s.name}>
                    {s.name} ({s.count})
                  </option>
                ))}
              </select>
            )}
            {(catalog.factKeys.length > 0 || factKey) && (
              <select
                className={selectCls}
                aria-label={t("atlas.col_facts")}
                value={factKey}
                onChange={(e) => {
                  cancel();
                  setFactKey(e.target.value);
                }}
              >
                <option value="">{t("atlas.all_facts")}</option>
                {catalog.factKeys.map((f) => (
                  <option key={f.name} value={f.name}>
                    {f.name} ({f.count})
                  </option>
                ))}
              </select>
            )}
            {(catalog.totalAtlas > 0 || status) && (
              <select
                className={selectCls}
                aria-label={t("atlas.all_status")}
                value={status}
                onChange={(e) => {
                  cancel();
                  setStatus(e.target.value);
                }}
              >
                <option value="">{t("atlas.all_status")}</option>
                <option value="indexed">{t("atlas.status_indexed")}</option>
                <option value="edited">{t("atlas.status_edited")}</option>
                <option value="raw">{t("atlas.status_raw")}</option>
                <option value="local">{t("atlas.status_local")}</option>
                <option value="failed">{t("atlas.status_failed")}</option>
              </select>
            )}
            <select
              className={selectCls}
              aria-label={t("atlas.take.title")}
              value={opinion}
              onChange={(e) => {
                cancel();
                setOpinion(e.target.value);
              }}
            >
              <option value="">{t("atlas.take.any")}</option>
              {OPINIONS.map((one) => (
                <option key={one} value={one}>
                  {t(`atlas.take.filter_${one}`)}
                </option>
              ))}
            </select>
            <select
              className={selectCls}
              aria-label={t("atlas.sort_relevance")}
              value={sort}
              onChange={(e) => {
                cancel();
                setSort(e.target.value);
              }}
            >
              <option value="relevance">{t("atlas.sort_relevance")}</option>
              <option value="newest">{t("atlas.sort_newest")}</option>
              <option value="oldest">{t("atlas.sort_oldest")}</option>
              <option value="title">{t("atlas.sort_title")}</option>
              <option value="observations">
                {t("atlas.sort_observations")}
              </option>
            </select>
            {(hasFilters || sort !== "relevance") && (
              <button
                type="button"
                onClick={clearFilters}
                className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="size-3" />
                {t("atlas.reset_filters")}
              </button>
            )}
          </div>
        )}

        {dbNotice && (
          <p role="status" className="text-xs text-muted-foreground">
            {dbNotice}
          </p>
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
          !results.length &&
          (query || hasFilters ? t("atlas.no_matches") : t("atlas.empty"))
        )}
      </div>

      {!loading && results.length > 0 && view === "cards" && (
        <ul className="divide-y overflow-hidden rounded-2xl border bg-background shadow-sm">
          {results.slice(0, visibleCount).map((record, i) => (
            <Result
              key={record.id}
              record={record}
              position={i < evidence.length ? i : undefined}
              canOrganize={canOrganize}
              organizingId={organizingId}
              onOrganize={(id) => void organizeOne(id)}
              onSelectTag={(tg) => {
                cancel();
                setTag(tag === tg ? "" : tg);
              }}
              onSelectKind={(k) => {
                cancel();
                setKind(kind === k ? "" : k);
              }}
              onSelectFactKey={(fk) => {
                cancel();
                setFactKey(factKey === fk ? "" : fk);
              }}
              onUpdated={refreshAll}
              open={openId === record.id}
              onOpen={(open) => setOpenId(open ? record.id : undefined)}
              onFind={find}
            />
          ))}
        </ul>
      )}

      {!loading && results.length > 0 && view === "table" && (
        <div className="overflow-x-auto rounded-2xl border bg-background shadow-sm">
          <table className="w-full min-w-[640px] border-collapse text-left text-xs">
            <thead className="border-b bg-muted/40 text-muted-foreground">
              <tr>
                <th className="px-3 py-2.5 font-medium">
                  {t("atlas.col_type")}
                </th>
                <th className="px-3 py-2.5 font-medium">
                  {t("atlas.col_item")}
                </th>
                <th className="px-3 py-2.5 font-medium">
                  {t("atlas.col_tags")}
                </th>
                <th className="px-3 py-2.5 font-medium">
                  {t("atlas.col_facts")}
                </th>
                <th className="px-3 py-2.5 font-medium">
                  {t("atlas.col_source")}
                </th>
                <th className="px-3 py-2.5 font-medium">
                  {t("atlas.col_saved")}
                </th>
                <th className="px-3 py-2.5 text-right font-medium">
                  {t("atlas.col_actions")}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {results.slice(0, visibleCount).map((record, i) => {
                const url =
                  record.url && /^https?:\/\//i.test(record.url)
                    ? record.url
                    : null;
                const facts = Object.entries(record.facts);
                const busy =
                  record.evidenceId !== null &&
                  organizingId === record.evidenceId;
                return (
                  <Fragment key={record.id}>
                    <tr
                      id={i < evidence.length ? "source-" + i : undefined}
                      className="align-top hover:bg-muted/20"
                    >
                      <td className="px-3 py-2.5">
                        <button
                          type="button"
                          onClick={() =>
                            setKind(kind === record.kind ? "" : record.kind)
                          }
                          className="rounded bg-teal-50 px-1.5 py-0.5 font-medium capitalize text-teal-800 dark:bg-teal-950/80 dark:text-teal-300"
                        >
                          {record.kind}
                        </button>
                      </td>
                      <td className="max-w-xs px-3 py-2.5 [overflow-wrap:anywhere]">
                        <div className="font-medium text-foreground">
                          {i < evidence.length && (
                            <span className="me-1 text-teal-700 dark:text-teal-300">
                              [{i + 1}]
                            </span>
                          )}
                          {url ? (
                            <a
                              href={url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="hover:underline"
                            >
                              {record.title || url}
                            </a>
                          ) : !record.receiptId ? (
                            <Link
                              className="hover:underline"
                              href={`/dashboard/preview/${record.id}`}
                            >
                              {record.title}
                            </Link>
                          ) : (
                            record.title
                          )}{" "}
                          {record.verdict && (
                            <VerdictChip verdict={record.verdict} />
                          )}
                        </div>
                        {(record.summary || record.why) && (
                          <p className="mt-0.5 line-clamp-2 text-muted-foreground">
                            {record.summary || record.why}
                          </p>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap gap-1">
                          {record.tags.map((tg) => (
                            <button
                              type="button"
                              key={tg}
                              onClick={() => setTag(tag === tg ? "" : tg)}
                              className="rounded bg-muted px-1.5 py-0.5 text-foreground/80 hover:bg-muted/70"
                            >
                              #{tg}
                            </button>
                          ))}
                        </div>
                      </td>
                      <td className="max-w-xs px-3 py-2.5">
                        <div className="flex flex-wrap gap-1">
                          {facts.slice(0, 4).map(([k, v]) => (
                            <button
                              type="button"
                              key={k}
                              onClick={() => setFactKey(factKey === k ? "" : k)}
                              className="rounded border px-1.5 py-0.5 text-left text-muted-foreground hover:bg-muted/50"
                            >
                              <strong className="text-foreground">{k}:</strong>{" "}
                              {v}
                            </button>
                          ))}
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-muted-foreground">
                        {record.source}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-muted-foreground">
                        {new Date(record.createdAt).toLocaleDateString()}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right">
                        <div className="inline-flex items-center gap-0.5">
                          {canOrganize && record.evidenceId !== null && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="size-7"
                              disabled={organizingId !== null}
                              aria-label={`${t("atlas.organize_one")}: ${record.title}`}
                              onClick={() =>
                                void organizeOne(record.evidenceId!)
                              }
                            >
                              {busy ? (
                                <LoaderCircle className="size-3.5 animate-spin" />
                              ) : (
                                <Sparkles className="size-3.5" />
                              )}
                            </Button>
                          )}
                          {record.evidenceId !== null && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="size-7"
                              aria-expanded={openId === record.id}
                              aria-label={`${t("atlas.item.show")}: ${record.title}`}
                              onClick={() =>
                                setOpenId(
                                  openId === record.id ? undefined : record.id,
                                )
                              }
                            >
                              <PanelBottomOpen className="size-3.5" />
                            </Button>
                          )}
                          {record.evidenceId !== null && (
                            <Button
                              variant="ghost"
                              size="icon"
                              className="size-7"
                              aria-label={`${t("atlas.edit_record")}: ${record.title}`}
                              onClick={() =>
                                setEditingTableId(
                                  editingTableId === record.evidenceId
                                    ? null
                                    : record.evidenceId,
                                )
                              }
                            >
                              <Pencil className="size-3.5" />
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                    {openId === record.id && record.evidenceId !== null && (
                      <tr>
                        <td colSpan={7} className="px-3 pb-3">
                          <AtlasItem
                            id={record.id}
                            onChanged={refreshAll}
                            onFind={find}
                          />
                        </td>
                      </tr>
                    )}
                    {editingTableId !== null &&
                      editingTableId === record.evidenceId && (
                        <tr>
                          <td colSpan={7} className="px-3 pb-3">
                            <RecordEditor
                              record={record}
                              onSaved={refreshAll}
                              onClose={() => setEditingTableId(null)}
                            />
                          </td>
                        </tr>
                      )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {!loading && results.length > visibleCount && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => setLimit(visibleCount + 15)}
        >
          {t("atlas.more")}
        </Button>
      )}
    </section>
  );
}
