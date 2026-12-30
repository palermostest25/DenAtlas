"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import RelativeTime from "@/components/ui/relative-time";
import { Textarea } from "@/components/ui/textarea";
import { useTranslation } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import type { ItemDetail } from "@/server/atlasConverse";
import { useMutation } from "@tanstack/react-query";
import { Contrast, Heart, Meh, ThumbsDown, ThumbsUp } from "lucide-react";

import type {
  Reaction,
  Statement,
  Verdict,
} from "@karakeep/db/atlasStatements";

import { atlasRequest, AtlasRequestError } from "./atlasClient";

const ICONS = {
  love: Heart,
  like: ThumbsUp,
  meh: Meh,
  dislike: ThumbsDown,
  mixed: Contrast,
};
const TONES: Record<Verdict, string> = {
  love: "border-rose-600/30 bg-rose-50 text-rose-800 dark:bg-rose-950/70 dark:text-rose-200",
  like: "border-teal-700/30 bg-teal-50 text-teal-800 dark:bg-teal-950/80 dark:text-teal-200",
  meh: "border-amber-600/30 bg-amber-50 text-amber-900 dark:bg-amber-950/70 dark:text-amber-200",
  dislike:
    "border-foreground/20 bg-muted text-foreground/80 dark:text-foreground/80",
  mixed: "border-foreground/20 bg-muted text-foreground/80",
};
const CHOICES: Reaction[] = ["love", "like", "meh", "dislike"];

/** What the owner thinks of an item, in a word. */
export function VerdictChip({ verdict }: { verdict: Verdict }) {
  const { t } = useTranslation();
  const Icon = ICONS[verdict];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium",
        TONES[verdict],
      )}
    >
      <Icon aria-hidden className="size-3" />
      {t(`atlas.take.${verdict}`)}
    </span>
  );
}

const isReaction = (value: string | null): value is Reaction =>
  CHOICES.some((one) => one === value);

/** One thing the owner said, with what it was about and when. */
export function Said({
  statement,
  children,
}: {
  statement: Statement;
  children?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const { value, scope, versus, words, createdAt } = statement;
  return (
    <li className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {isReaction(value) && <VerdictChip verdict={value} />}
      {scope && <span className="font-medium">{scope}</span>}
      {versus && <span>{t("atlas.take.over", { name: versus })}</span>}
      {words && (
        <q dir="auto" className="min-w-0">
          {words}
        </q>
      )}
      <span className="text-muted-foreground">
        <RelativeTime date={new Date(createdAt)} />
      </span>
      {children}
    </li>
  );
}

interface Draft {
  /** Empty leaves the reaction as it is. */
  value: string;
  scope: string;
  words: string;
}

/** The owner's own opinion of an item: reactions, notes and their history. */
export default function AtlasTake({
  item,
  opinions,
  onChange,
  onReload,
}: {
  item: string;
  opinions: ItemDetail["opinions"];
  /** Gets the item as it was read back after saving. */
  onChange: (detail: ItemDetail | null) => void;
  onReload: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<Draft>();
  const [last, setLast] = useState<string>();
  const [forgetting, setForgetting] = useState(false);
  const { current, revision } = opinions;
  const history = opinions.history.filter((one) => one.state !== "current");
  const overall = current.find((one) => !one.scope && !one.versus);
  // The reaction buttons already show one without any words.
  const said = current.filter((one) => one.words || one.scope || one.versus);

  const change = useMutation({
    mutationFn: (body: Record<string, unknown> & { action: string }) =>
      atlasRequest<ItemDetail | { undone?: boolean; forgotten?: number }>(
        "mark",
        body,
      ),
    onSuccess: (reply, body) => {
      setDraft(undefined);
      setForgetting(false);
      setLast(
        body.action === "rate" || body.action === "clear"
          ? String(body.requestId)
          : undefined,
      );
      if ("record" in reply) onChange(reply);
      else onChange(null);
    },
    onError: (error) => {
      // It was changed somewhere else, so show that before saving over it.
      if (error instanceof AtlasRequestError && error.status === 409)
        onReload();
    },
  });
  const save = (parts: { value?: string; scope?: string }[], words = "") =>
    change.mutate({
      action: "rate",
      requestId: crypto.randomUUID(),
      item,
      parts,
      words,
      expected: revision,
    });
  const conflict =
    change.error instanceof AtlasRequestError && change.error.status === 409;

  return (
    <section
      aria-label={t("atlas.take.title")}
      className="space-y-2.5"
      aria-busy={change.isPending}
    >
      <h4 className="text-sm font-semibold">{t("atlas.take.title")}</h4>
      <div className="flex flex-wrap gap-1.5" role="group">
        {CHOICES.map((value) => {
          const Icon = ICONS[value];
          const on = overall?.value === value;
          return (
            <button
              key={value}
              type="button"
              aria-pressed={on}
              disabled={change.isPending}
              onClick={() =>
                !on &&
                // A note without a reaction gets one. Another reaction is a
                // change of mind, so what was said before is history.
                save([{ value }], overall?.value ? "" : overall?.words)
              }
              className={cn(
                "inline-flex min-h-9 items-center gap-1.5 rounded-lg border bg-background px-3 text-xs font-medium hover:bg-muted disabled:opacity-60",
                on && TONES[value],
              )}
            >
              <Icon
                aria-hidden
                className={cn(
                  "size-4",
                  on && value === "love" && "fill-current",
                )}
              />
              {t(`atlas.take.${value}`)}
            </button>
          );
        })}
      </div>

      {said.length > 0 && (
        <ul className="space-y-1.5">
          {said.map((one) => (
            <Said key={one.id} statement={one}>
              {!one.versus && (
                <button
                  type="button"
                  className="font-medium underline underline-offset-2"
                  onClick={() =>
                    setDraft({
                      value: one.value ?? "",
                      scope: one.scope,
                      words: one.words,
                    })
                  }
                >
                  {t("actions.edit")}
                </button>
              )}
            </Said>
          ))}
        </ul>
      )}

      {draft ? (
        <form
          className="grid gap-2 sm:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault();
            const scope = draft.scope.trim();
            save(
              [
                {
                  ...(draft.value && { value: draft.value }),
                  ...(scope && { scope }),
                },
              ],
              draft.words.trim(),
            );
          }}
        >
          <label className="grid gap-1 font-medium sm:col-span-2">
            {t("atlas.take.words")}
            <Textarea
              autoFocus
              rows={2}
              dir="auto"
              className="text-sm"
              maxLength={2000}
              value={draft.words}
              onChange={(e) => setDraft({ ...draft, words: e.target.value })}
            />
          </label>
          <label className="grid gap-1 font-medium">
            {t("atlas.take.scope")}
            <Input
              className="h-9 text-sm"
              maxLength={80}
              placeholder={t("atlas.take.scope_example")}
              value={draft.scope}
              onChange={(e) => setDraft({ ...draft, scope: e.target.value })}
            />
          </label>
          <label className="grid gap-1 font-medium">
            {t("atlas.take.reaction")}
            <select
              className="h-9 rounded-md border bg-background px-2 text-sm"
              value={draft.value}
              onChange={(e) => setDraft({ ...draft, value: e.target.value })}
            >
              <option value="">{t("atlas.take.keep")}</option>
              {CHOICES.map((value) => (
                <option key={value} value={value}>
                  {t(`atlas.take.${value}`)}
                </option>
              ))}
            </select>
          </label>
          <div className="flex gap-2 sm:col-span-2">
            <Button
              size="sm"
              type="submit"
              disabled={
                change.isPending || (!draft.words.trim() && !draft.value)
              }
            >
              {t("actions.save")}
            </Button>
            <Button
              size="sm"
              type="button"
              variant="ghost"
              onClick={() => setDraft(undefined)}
            >
              {t("actions.cancel")}
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <button
            type="button"
            className="py-1 font-medium underline underline-offset-2"
            onClick={() => setDraft({ value: "", scope: "", words: "" })}
          >
            {t("atlas.take.add_note")}
          </button>
          {current.length > 0 && (
            <button
              type="button"
              disabled={change.isPending}
              className="py-1 font-medium underline underline-offset-2"
              onClick={() =>
                change.mutate({
                  action: "clear",
                  requestId: crypto.randomUUID(),
                  item,
                  expected: revision,
                })
              }
            >
              {t("atlas.take.clear")}
            </button>
          )}
          {opinions.history.length > 0 && !forgetting && (
            <button
              type="button"
              className="py-1 font-medium underline underline-offset-2"
              onClick={() => setForgetting(true)}
            >
              {t("atlas.take.forget")}
            </button>
          )}
          {last && !change.isPending && (
            <span role="status">
              {t("atlas.take.saved")}{" "}
              <button
                type="button"
                className="py-1 font-medium underline underline-offset-2"
                onClick={() =>
                  change.mutate({ action: "undo", requestId: last })
                }
              >
                {t("actions.undo")}
              </button>
            </span>
          )}
        </div>
      )}
      {change.isError && (
        <p role="alert" className="text-destructive">
          {t(conflict ? "atlas.take.conflict" : "atlas.take.error")}
        </p>
      )}

      {history.length > 0 && (
        <details>
          <summary className="cursor-pointer py-1 font-medium">
            {t("atlas.take.history", { count: history.length })}
          </summary>
          <ul className="space-y-1.5 border-s ps-3">
            {history.map((one) => (
              <Said key={one.id} statement={one}>
                {one.state !== "past" && (
                  <span className="text-muted-foreground">
                    {t(
                      one.state === "undone"
                        ? "atlas.take.was_undone"
                        : one.state === "review"
                          ? "atlas.take.in_review"
                          : "atlas.take.was_cleared",
                    )}
                  </span>
                )}
              </Said>
            ))}
          </ul>
        </details>
      )}
      {forgetting && (
        <p className="flex flex-wrap items-center gap-2">
          {t("atlas.take.forget_confirm")}
          <Button
            size="sm"
            variant="destructive"
            disabled={change.isPending}
            onClick={() => change.mutate({ action: "forget", item })}
          >
            {t("atlas.take.forget")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setForgetting(false)}
          >
            {t("actions.cancel")}
          </Button>
        </p>
      )}
    </section>
  );
}
