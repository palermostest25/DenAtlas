"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/lib/i18n/client";
import type { ItemDetail, OpinionReply } from "@/server/atlasConverse";
import { useMutation } from "@tanstack/react-query";
import { CircleCheck, CircleHelp } from "lucide-react";

import { atlasRequest } from "./atlasClient";
import { Said } from "./AtlasTake";

/** Confirms an opinion, or asks what it was about before saving anything. */
export default function AtlasSaid({
  reply,
  onReply,
  onChanged,
}: {
  reply: OpinionReply;
  onReply: (reply: OpinionReply) => void;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const [undone, setUndone] = useState(false);
  const { saved, choices, missing, draft } = reply;

  const undo = useMutation({
    mutationFn: (requestId: string) =>
      atlasRequest<{ undone: boolean }>("mark", { action: "undo", requestId }),
    onSuccess: (result) => {
      setUndone(result.undone);
      onChanged();
    },
  });
  const save = useMutation({
    mutationFn: async (item: string) => {
      if (!draft) throw new Error("Nothing to save");
      const { requestId, parts, words } = draft;
      const detail = await atlasRequest<ItemDetail>("mark", {
        action: "rate",
        requestId,
        item,
        words,
        parts: parts.map(({ value, scope, versus }) => ({
          ...(value !== undefined && { value }),
          ...(scope && { scope }),
          ...(versus && { versus }),
        })),
      });
      return { detail, requestId };
    },
    onSuccess: ({ detail, requestId }) => {
      const { record, opinions } = detail;
      onReply({
        kind: "opinion",
        answer: "",
        saved: {
          item: record.id,
          title: record.title,
          url: record.url,
          source: record.source,
          requestId,
          revision: opinions.revision,
          verdict: opinions.verdict,
          parts: opinions.current.filter((one) => one.requestId === requestId),
        },
      });
      onChanged();
    },
  });
  /** Keeps it as a note by itself when nothing saved goes by that name. */
  const note = useMutation({
    mutationFn: async () => {
      const response = await fetch("/api/atlas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          requestId: draft?.requestId,
          text: draft?.words,
        }),
      });
      if (!response.ok) throw new Error(response.statusText);
    },
    onSuccess: onChanged,
  });
  const failed = undo.isError || save.isError || note.isError;
  const Icon = saved ? CircleCheck : CircleHelp;

  return (
    <article
      role="status"
      className="space-y-2.5 rounded-xl border border-teal-600/25 bg-background p-4 text-sm shadow-sm"
    >
      <p className="flex items-start gap-2 font-medium">
        <Icon
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-teal-700 dark:text-teal-400"
        />
        {undone
          ? t("atlas.said.undone")
          : saved
            ? t("atlas.said.saved", { title: saved.title })
            : missing
              ? t("atlas.said.missing", { name: missing })
              : !choices
                ? reply.answer
                : t(choices.length ? "atlas.said.which" : "atlas.said.unclear")}
      </p>
      {saved && !undone && (
        <>
          <ul className="space-y-1.5 text-xs">
            {saved.parts.map((one) => (
              <Said key={one.id} statement={one} />
            ))}
          </ul>
          <Button
            size="sm"
            variant="outline"
            disabled={undo.isPending}
            onClick={() => undo.mutate(saved.requestId)}
          >
            {t("actions.undo")}
          </Button>
        </>
      )}
      {!!choices?.length && (
        <div className="flex flex-wrap gap-2">
          {choices.map((one) => (
            <Button
              key={one.item}
              size="sm"
              variant="outline"
              className="h-auto max-w-full flex-col items-start gap-0 whitespace-normal py-1.5 text-start max-sm:h-auto"
              disabled={save.isPending}
              onClick={() => save.mutate(one.item)}
            >
              <span className="[overflow-wrap:anywhere]">{one.title}</span>
              <span className="max-w-full truncate text-xs font-normal text-muted-foreground">
                {one.url?.replace(/^https?:\/\//, "") ?? one.source}
              </span>
            </Button>
          ))}
        </div>
      )}
      {missing &&
        (note.isSuccess ? (
          <p>{t("atlas.said.noted")}</p>
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled={note.isPending || !draft}
            onClick={() => note.mutate()}
          >
            {t("atlas.said.save_note")}
          </Button>
        ))}
      {failed && (
        <p role="alert" className="text-xs text-destructive">
          {t("atlas.take.error")}
        </p>
      )}
    </article>
  );
}
