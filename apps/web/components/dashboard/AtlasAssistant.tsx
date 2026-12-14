"use client";

import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useTranslation } from "@/lib/i18n/client";
import { useQuery } from "@tanstack/react-query";
import { ArrowUp, MessageCircle, Trash2 } from "lucide-react";

import type { Turn } from "@karakeep/db/assistant";

const endpoint = "/api/atlas?conversation";
interface Thread {
  turns: Turn[];
  provider: { host: string; model: string } | null;
}

export default function AtlasAssistant({ owner }: { owner: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const { data, isError, refetch } = useQuery({
    queryKey: ["atlas-conversation", owner],
    enabled: open,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }): Promise<Thread> => {
      const response = await fetch(endpoint, { signal, cache: "no-store" });
      if (!response.ok) throw new Error();
      return response.json();
    },
  });
  async function submit(question: string | null, approved: string[] = []) {
    if (busy) return;
    if (question === null && !window.confirm(t("atlas.clear_confirm"))) return;
    const request = new AbortController();
    controller.current = request;
    setFailed(false);
    setBusy(true);
    try {
      const result = await fetch(endpoint, {
        method: question === null ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        signal: request.signal,
        body: JSON.stringify(
          question === null
            ? { confirm: true }
            : { question, selected: approved },
        ),
      });
      if (!result.ok) throw new Error();
      setSelected([]);
      if (!approved.length) setDraft("");
      await refetch();
    } catch {
      if (!request.signal.aborted) setFailed(true);
    } finally {
      setBusy(false);
      controller.current = null;
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!value) {
          controller.current?.abort();
          setSelected([]);
        }
        setOpen(value);
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("atlas.assistant")}
          title={t("atlas.assistant")}
        >
          <MessageCircle className="size-5" />
        </Button>
      </DialogTrigger>
      <DialogContent
        sheetOnPhone
        className="left-auto right-0 top-0 h-dvh translate-x-0 translate-y-0 grid-rows-[auto_minmax(0,1fr)_auto] rounded-none p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]"
      >
        <DialogHeader>
          <DialogTitle>{t("atlas.assistant")}</DialogTitle>
          <DialogDescription>{t("atlas.local")}</DialogDescription>
        </DialogHeader>
        <div
          className="space-y-5 overflow-y-auto text-sm [overflow-wrap:anywhere]"
          aria-live="polite"
        >
          {isError || failed ? (
            <p role="alert">{t("atlas.load_error")}</p>
          ) : !data ? (
            t("atlas.loading")
          ) : null}
          {data && !data.turns.length && (
            <div className="space-y-3 py-4">
              <p className="font-medium">{t("atlas.try")}</p>
              {[t("atlas.example_gateway"), t("atlas.example_files")].map(
                (question) => (
                  <button
                    type="button"
                    key={question}
                    className="block w-full rounded-xl border p-3 text-start hover:bg-muted"
                    onClick={() => setDraft(question)}
                  >
                    {question}
                  </button>
                ),
              )}
            </div>
          )}
          {data?.turns
            .slice()
            .reverse()
            .map((turn, index) => (
              <section
                key={data.turns.length - index}
                className="space-y-3 border-b pb-4"
              >
                <h3
                  dir="auto"
                  className="rounded-xl bg-muted px-4 py-3 font-medium"
                >
                  {turn.question}
                </h3>
                {turn.model && (
                  <p className="text-xs text-muted-foreground">
                    {turn.answer ? turn.model : t("atlas.model_error")}
                  </p>
                )}
                {turn.answer && (
                  <p className="whitespace-pre-wrap leading-relaxed" dir="auto">
                    {turn.answer}
                  </p>
                )}
                <p className="text-xs font-medium text-muted-foreground">
                  {turn.citations.length
                    ? t("atlas.matches")
                    : t("atlas.no_matches")}
                </p>
                {turn.citations.map((record, position) => (
                  <div
                    key={record.id}
                    className="space-y-1 border-s-2 border-teal-500 ps-3"
                  >
                    <p className="font-semibold">
                      [{position + 1}]{" "}
                      {record.url && /^https?:\/\//i.test(record.url) ? (
                        <a
                          href={record.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="underline underline-offset-2"
                        >
                          {record.title}
                        </a>
                      ) : (
                        record.title
                      )}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {record.source} ·{" "}
                      {new Date(record.createdAt).toLocaleDateString()}
                    </p>
                    <p dir="auto">{record.why || t("atlas.unknown")}</p>
                    <p
                      className="whitespace-pre-wrap text-xs leading-relaxed"
                      dir="auto"
                    >
                      {record.text}
                    </p>
                    {index === 0 &&
                      data.provider &&
                      record.source === "Manual" &&
                      record.id.includes(":") && (
                        <label className="flex items-center gap-2 py-1 text-xs">
                          <input
                            type="checkbox"
                            checked={selected.includes(record.id)}
                            onChange={(event) =>
                              setSelected(
                                event.target.checked
                                  ? [...selected, record.id]
                                  : selected.filter((id) => id !== record.id),
                              )
                            }
                          />
                          {t("atlas.include")}
                        </label>
                      )}
                  </div>
                ))}
                {index === 0 && selected.length > 0 && data.provider && (
                  <div className="space-y-2 rounded-lg border p-3">
                    <p>
                      {t("atlas.share", {
                        host: data.provider.host,
                        model: data.provider.model,
                      })}
                    </p>
                    <Button
                      disabled={busy}
                      onClick={() => void submit(turn.question, selected)}
                    >
                      {t("atlas.summarize")}
                    </Button>
                  </div>
                )}
              </section>
            ))}
        </div>
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (draft.trim()) void submit(draft.trim());
          }}
        >
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("atlas.clear")}
            disabled={busy || !data?.turns.length}
            onClick={() => void submit(null)}
          >
            <Trash2 className="size-4" />
          </Button>
          <Input
            maxLength={512}
            value={draft}
            disabled={busy}
            placeholder={t("atlas.ask")}
            aria-label={t("atlas.ask")}
            onChange={(event) => setDraft(event.target.value)}
          />
          {busy ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => controller.current?.abort()}
            >
              {t("actions.cancel")}
            </Button>
          ) : (
            <Button
              type="submit"
              size="icon"
              disabled={!draft.trim()}
              aria-label={t("atlas.ask")}
            >
              <ArrowUp className="size-4" />
            </Button>
          )}
        </form>
      </DialogContent>
    </Dialog>
  );
}
