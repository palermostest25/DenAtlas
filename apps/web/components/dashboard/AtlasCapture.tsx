"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useTranslation } from "@/lib/i18n/client";
import { Check, Loader2, Plus, Sparkles, Undo2, X } from "lucide-react";

interface StructuredPreview {
  id: string;
  title: string;
  kind: string;
  summary: string;
  tags: string[];
  facts: Record<string, string>;
}

interface Receipt {
  receiptId: string;
  count: number;
  tasks: string[];
  aiStatus?: "indexed" | "local" | "raw" | "failed";
  aiModel?: string | null;
  aiHost?: string | null;
  aiFallback?: boolean;
  records?: StructuredPreview[];
}

interface Draft {
  text: string;
  why: string;
  requestId?: string;
}

const empty: Draft = { text: "", why: "" };

function remember(key: string, draft?: Draft) {
  try {
    if (draft) sessionStorage.setItem(key, JSON.stringify(draft));
    else sessionStorage.removeItem(key);
  } catch {
    return;
  }
}

function AddTodo({ title }: { title: string }) {
  const { t } = useTranslation();
  const [state, setState] = useState<"adding" | "added" | "failed">();
  async function add() {
    setState("adding");
    try {
      const response = await fetch("/api/atlas?todos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: title.slice(0, 500) }),
      });
      setState(response.ok ? "added" : "failed");
    } catch {
      setState("failed");
    }
  }
  return (
    <>
      {" "}
      {state === "added" ? (
        <span role="status" className="text-muted-foreground">
          {t("atlas.todo_added")}
        </span>
      ) : (
        <button
          type="button"
          disabled={state === "adding"}
          onClick={() => void add()}
          className="font-medium text-teal-800 hover:underline disabled:opacity-50 dark:text-teal-300"
        >
          {t("atlas.todo_add")}
        </button>
      )}
      {state === "failed" && (
        <span role="alert" className="block text-destructive">
          {t("atlas.todo_add_error")}
        </span>
      )}
    </>
  );
}

export default function AtlasCapture({
  userId,
  aiAvailable,
  aiIngestDefault,
  todos,
  onChange,
}: {
  userId: string;
  aiAvailable?: boolean;
  aiIngestDefault?: boolean;
  todos?: boolean;
  onChange: () => void;
}) {
  const { t } = useTranslation();
  const key = `atlas:pending:${userId}`;
  const [draft, setDraft] = useState<Draft>(empty);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [organizeOverride, setOrganizeOverride] = useState<boolean | null>(
    null,
  );
  const organize = organizeOverride ?? aiIngestDefault ?? true;
  const [receipt, setReceipt] = useState<Receipt>();
  const [message, setMessage] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    try {
      const stored = sessionStorage.getItem(key);
      if (!stored) return;
      const pending: Draft = JSON.parse(stored);
      if (
        pending.requestId &&
        typeof pending.text === "string" &&
        typeof pending.why === "string"
      ) {
        setDraft(pending);
        setOpen(true);
        setMessage(t("atlas.pending"));
      }
    } catch {
      return;
    }
  }, [key, t]);

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  function edit(changes: Partial<Draft>) {
    if (draft.requestId) remember(key);
    setDraft({ ...draft, ...changes, requestId: undefined });
    setMessage("");
  }

  async function submit(undo: boolean) {
    if (busy || (!undo && !draft.text.trim())) return;
    setBusy(true);
    setMessage("");
    try {
      const useAi = Boolean(aiAvailable && organize);
      const body: (Draft & { organize?: boolean }) | { receiptId?: string } =
        undo
          ? { receiptId: receipt?.receiptId }
          : {
              ...draft,
              requestId: draft.requestId ?? crypto.randomUUID(),
              ...(aiAvailable ? { organize: useAi } : {}),
            };
      if ("text" in body) {
        setDraft({ text: body.text, why: body.why, requestId: body.requestId });
        remember(key, {
          text: body.text,
          why: body.why,
          requestId: body.requestId,
        });
      }
      const response = await fetch("/api/atlas", {
        method: undo ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(useAi ? 60000 : 30000),
      });
      const result = await response.json();
      if (!response.ok) {
        if (typeof result.error !== "string")
          throw new Error(response.statusText);
        setMessage(result.error);
        return;
      }
      if (undo) {
        setReceipt(undefined);
        setMessage(t("atlas.undone"));
      } else {
        setReceipt(result);
        remember(key);
        setDraft(empty);
        setOpen(false);
      }
      onChange();
    } catch {
      setMessage(undo ? t("atlas.undo_error") : t("atlas.save_error"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button
        className="h-11 gap-2 rounded-xl bg-teal-700 text-white hover:bg-teal-800 dark:bg-teal-400 dark:text-teal-950 dark:hover:bg-teal-300 sm:h-12"
        aria-expanded={open}
        aria-label={open ? t("actions.close") : t("atlas.capture")}
        disabled={busy}
        onClick={() => setOpen(!open)}
      >
        {open ? <X className="size-4" /> : <Plus className="size-4" />}
        <span className="hidden sm:inline">
          {open ? t("actions.close") : t("atlas.capture")}
        </span>
      </Button>
      {open && (
        <form
          className="col-span-full space-y-2.5 rounded-xl border bg-background p-3 shadow-sm"
          onSubmit={(event) => {
            event.preventDefault();
            void submit(false);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || busy) return;
            if (event.key === "Escape") setOpen(false);
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              event.currentTarget.requestSubmit();
            }
          }}
        >
          <Textarea
            ref={input}
            required
            rows={4}
            dir="auto"
            disabled={busy}
            aria-label={t("atlas.prompt")}
            placeholder={t("atlas.prompt")}
            value={draft.text}
            onChange={(event) => edit({ text: event.target.value })}
          />
          <div className="flex flex-wrap items-center justify-end gap-2 sm:flex-nowrap">
            <Input
              dir="auto"
              disabled={busy}
              aria-label={t("atlas.why")}
              placeholder={t("atlas.why")}
              value={draft.why}
              onChange={(event) => edit({ why: event.target.value })}
            />
            <Button
              type="submit"
              disabled={busy || !draft.text.trim()}
              aria-keyshortcuts="Control+Enter Meta+Enter"
            >
              {busy && <Loader2 className="size-4 motion-safe:animate-spin" />}
              {busy && aiAvailable && organize
                ? t("atlas.organizing")
                : draft.requestId
                  ? t("actions.retry")
                  : t("actions.save")}
            </Button>
          </div>
          {aiAvailable && (
            <label className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={organize}
                disabled={busy}
                onChange={(event) => setOrganizeOverride(event.target.checked)}
              />
              <span className="inline-flex items-center gap-1 font-medium text-foreground">
                <Sparkles className="size-3.5 text-teal-700 dark:text-teal-300" />
                {t("atlas.ingest_toggle")}
              </span>
              <span>{t("atlas.ingest_hint")}</span>
            </label>
          )}
        </form>
      )}
      <div
        role="status"
        className="col-span-full space-y-2 text-sm [overflow-wrap:anywhere] empty:hidden"
      >
        {receipt && (
          <div className="space-y-2 rounded-lg bg-muted px-3 py-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <Check
                aria-hidden
                className="size-4 text-teal-700 dark:text-teal-400"
              />
              <span className="min-w-32 flex-1 font-medium">
                {t("atlas.saved", { count: receipt.count })}
              </span>
              {receipt.aiStatus === "indexed" && receipt.aiModel && (
                <span className="inline-flex items-center gap-1 rounded-md bg-teal-100 px-2 py-0.5 text-xs font-medium text-teal-900 dark:bg-teal-950 dark:text-teal-200">
                  <Sparkles className="size-3" />
                  {receipt.aiFallback ? `${t("atlas.backup_used")} · ` : ""}
                  {t("atlas.organized_by", { model: receipt.aiModel })}
                </span>
              )}
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void submit(true)}
              >
                <Undo2 className="size-4" />
                {t("actions.undo")}
              </Button>
            </div>
            {receipt.aiStatus === "local" && (
              <p className="text-xs text-muted-foreground">
                {t("atlas.saved_local")}
              </p>
            )}
            {receipt.aiStatus === "failed" && (
              <p className="text-xs text-muted-foreground">
                {t("atlas.saved_raw_fallback")}
              </p>
            )}
            {receipt.aiStatus === "indexed" &&
              receipt.records &&
              receipt.records.length > 0 && (
                <div className="space-y-1.5 border-t pt-2 text-xs">
                  {receipt.records.slice(0, 3).map((rec) => (
                    <div key={rec.id} className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded bg-background px-1.5 py-0.5 font-medium capitalize text-teal-800 dark:text-teal-300">
                          {rec.kind}
                        </span>
                        <span className="font-medium text-foreground">
                          {rec.title}
                        </span>
                      </div>
                      {rec.summary && (
                        <p className="text-muted-foreground">{rec.summary}</p>
                      )}
                      {(rec.tags.length > 0 ||
                        Object.keys(rec.facts).length > 0) && (
                        <div className="flex flex-wrap gap-1">
                          {rec.tags.map((tag) => (
                            <span
                              key={tag}
                              className="rounded bg-background px-1.5 py-0.5 text-muted-foreground"
                            >
                              #{tag}
                            </span>
                          ))}
                          {Object.entries(rec.facts)
                            .slice(0, 4)
                            .map(([k, v]) => (
                              <span
                                key={k}
                                className="rounded border bg-background px-1.5 py-0.5 text-muted-foreground"
                              >
                                <strong className="font-medium text-foreground">
                                  {k}:
                                </strong>{" "}
                                {v}
                              </span>
                            ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            {receipt.tasks.length > 0 && (
              <div className="border-t pt-2">
                <p className="font-medium">{t("atlas.tasks")}</p>
                <ul className="list-inside list-disc">
                  {receipt.tasks.map((task, index) => (
                    <li key={`${index}:${task}`}>
                      {task}
                      {todos && <AddTodo title={task} />}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
        {message && <p>{message}</p>}
      </div>
    </>
  );
}
