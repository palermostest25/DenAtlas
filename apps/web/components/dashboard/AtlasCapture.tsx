"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useTranslation } from "@/lib/i18n/client";
import { Check, Loader2, Plus, Undo2, X } from "lucide-react";

interface Receipt {
  receiptId: string;
  count: number;
  tasks: string[];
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

export default function AtlasCapture({
  userId,
  onChange,
}: {
  userId: string;
  onChange: () => void;
}) {
  const { t } = useTranslation();
  const key = `atlas:pending:${userId}`;
  const [draft, setDraft] = useState<Draft>(empty);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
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
      const body: Draft | { receiptId?: string } = undo
        ? { receiptId: receipt?.receiptId }
        : { ...draft, requestId: draft.requestId ?? crypto.randomUUID() };
      if ("text" in body) {
        setDraft(body);
        remember(key, body);
      }
      const response = await fetch("/api/atlas", {
        method: undo ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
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
          className="col-span-full space-y-2 rounded-xl border bg-background p-3 shadow-sm"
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
              {draft.requestId ? t("actions.retry") : t("actions.save")}
            </Button>
          </div>
        </form>
      )}
      <div
        role="status"
        className="col-span-full space-y-2 text-sm [overflow-wrap:anywhere] empty:hidden"
      >
        {receipt && (
          <div className="rounded-lg bg-muted px-3 py-2">
            <div className="flex items-center gap-2">
              <Check
                aria-hidden
                className="size-4 text-teal-700 dark:text-teal-400"
              />
              <span className="flex-1">
                {t("atlas.saved", { count: receipt.count })}
              </span>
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
            {receipt.tasks.length > 0 && (
              <div className="mt-2">
                <p className="font-medium">{t("atlas.tasks")}</p>
                <ul className="list-inside list-disc">
                  {receipt.tasks.map((task, index) => (
                    <li key={`${index}:${task}`}>{task}</li>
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
