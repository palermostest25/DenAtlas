"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/lib/i18n/client";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, LoaderCircle, Undo2 } from "lucide-react";

import type { Plan, RepairItem, Repairs as RepairList } from "./api";
import { request, RequestError } from "./api";
import { ExternalLink, firstChoice, PlanChooser } from "./PlanView";
import type { Choice } from "./PlanView";

interface Proposal {
  plan: Plan | null;
  choice: Choice;
  on: boolean;
  error?: boolean;
}

const PAGE = 10;

/** Only its finished copy shows up twice, so there is nothing to look up. */
const onlyCopy = (item: RepairItem) => item.issues.join() === "copy";

export default function Repairs() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [shown, setShown] = useState(PAGE);
  const [proposals, setProposals] = useState<Record<number, Proposal>>({});
  const [message, setMessage] = useState("");
  const list = useMutation({
    mutationFn: () => request<RepairList>({ action: "repairs" }),
  });
  const propose = (id: number, proposal: Proposal) =>
    setProposals((all) => ({ ...all, [id]: proposal }));

  // Three at a time, since each one is looked up.
  const look = useMutation({
    mutationFn: async (items: RepairItem[]) => {
      const queue = items.values();
      await Promise.all(
        [1, 2, 3].map(async () => {
          for (const item of queue) {
            const id = item.evidenceId;
            if (onlyCopy(item)) {
              propose(id, {
                plan: null,
                choice: { resources: [], corrections: [], ready: true },
                on: true,
              });
              continue;
            }
            try {
              const plan = await request<Plan>({
                action: "plan",
                evidenceId: id,
              });
              propose(id, {
                plan,
                choice: firstChoice(plan),
                on: !plan.questions.length && plan.resources.length > 0,
              });
            } catch {
              propose(id, {
                plan: null,
                choice: { resources: [], corrections: [], ready: false },
                on: false,
                error: true,
              });
            }
          }
        }),
      );
    },
  });
  const apply = useMutation({
    mutationFn: async (ids: number[]) => {
      let done = 0;
      for (const evidenceId of ids) {
        const { resources } = proposals[evidenceId].choice;
        await request({ action: "repair", repair: { evidenceId, resources } });
        done++;
      }
      return done;
    },
    onSuccess: (count) => setMessage(t("atlas.auto.repaired", { count })),
    onError: () => setMessage(t("atlas.auto.failed")),
    onSettled: () => {
      list.mutate();
      void client.invalidateQueries({ queryKey: ["atlas"] });
    },
  });
  const undo = useMutation({
    mutationFn: (id: string) => request({ action: "undo", id }),
    onSuccess: () => {
      setMessage(t("atlas.auto.undone"));
      list.mutate();
      void client.invalidateQueries({ queryKey: ["atlas"] });
    },
    onError: (error) =>
      setMessage(
        t(
          error instanceof RequestError && error.status === 409
            ? "atlas.auto.undo_edited"
            : "atlas.auto.failed",
        ),
      ),
  });

  const items = list.data?.items ?? [];
  const visible = items.slice(0, shown);
  const waiting = visible.filter((item) => !proposals[item.evidenceId]);
  const chosen = visible
    .map((item) => item.evidenceId)
    .filter((id) => proposals[id]?.on && proposals[id].choice.ready);
  const busy = list.isPending || look.isPending || apply.isPending;

  return (
    <div className="space-y-4">
      <p className="text-muted-foreground">{t("atlas.auto.repair_hint")}</p>
      {!list.data && (
        <Button
          type="button"
          variant="outline"
          disabled={list.isPending}
          onClick={() => list.mutate()}
        >
          {list.isPending && <LoaderCircle className="size-4 animate-spin" />}
          {t("atlas.auto.repair_find")}
        </Button>
      )}
      {list.isError && <p role="alert">{t("atlas.auto.failed")}</p>}
      {list.data && (
        <>
          <p className="font-medium">
            {t("atlas.auto.repair_found", { count: items.length })}
          </p>
          <ul className="divide-y">
            {visible.map((item) => {
              const proposal = proposals[item.evidenceId];
              return (
                <li key={item.evidenceId} className="space-y-3 py-4 first:pt-0">
                  <div className="flex gap-3">
                    <input
                      type="checkbox"
                      className="mt-1 size-4 shrink-0"
                      aria-label={item.title}
                      disabled={!proposal?.choice.ready}
                      checked={!!proposal?.on && proposal.choice.ready}
                      onChange={(e) =>
                        propose(item.evidenceId, {
                          ...proposal,
                          on: e.target.checked,
                        })
                      }
                    />
                    <div className="min-w-0 flex-1 space-y-2">
                      <p className="font-medium">{item.title}</p>
                      {item.url && (
                        <p className="break-all text-xs text-muted-foreground">
                          {item.url}
                        </p>
                      )}
                      <div className="flex flex-wrap gap-1">
                        {item.issues.map((issue) => (
                          <Badge key={issue} variant="outline">
                            {t(`atlas.auto.issue_${issue}`)}
                          </Badge>
                        ))}
                      </div>
                      {proposal && (
                        <>
                          <ArrowDown className="size-4 text-muted-foreground" />
                          {proposal.error ? (
                            <p>{t("atlas.auto.failed")}</p>
                          ) : proposal.plan ? (
                            <PlanChooser
                              id={`repair-${item.evidenceId}`}
                              plan={proposal.plan}
                              onChange={(choice) =>
                                propose(item.evidenceId, {
                                  ...proposal,
                                  choice,
                                  on: choice.ready,
                                })
                              }
                            />
                          ) : (
                            <p>{t("atlas.auto.repair_copy")}</p>
                          )}
                        </>
                      )}
                      <p className="text-xs">
                        <ExternalLink
                          href={item.taskUrl}
                          text={t("atlas.auto.open_task")}
                        />
                      </p>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap gap-2">
            {waiting.length > 0 && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => look.mutate(waiting)}
              >
                {look.isPending && (
                  <LoaderCircle className="size-4 animate-spin" />
                )}
                {t("atlas.auto.repair_look", { count: waiting.length })}
              </Button>
            )}
            {chosen.length > 0 && (
              <Button
                type="button"
                disabled={busy}
                onClick={() => apply.mutate(chosen)}
              >
                {apply.isPending && (
                  <LoaderCircle className="size-4 animate-spin" />
                )}
                {t("atlas.auto.repair_apply", { count: chosen.length })}
              </Button>
            )}
            {items.length > shown && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => setShown(shown + PAGE)}
              >
                {t("actions.load_more")}
              </Button>
            )}
          </div>
          {list.data.changes.length > 0 && (
            <details>
              <summary className="cursor-pointer">
                {t("atlas.auto.repair_changes", {
                  count: list.data.changes.length,
                })}
              </summary>
              <ul className="mt-2 divide-y">
                {list.data.changes.map((change) => (
                  <li key={change.id} className="flex items-start gap-3 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="text-muted-foreground line-through">
                        {change.before.title}
                      </p>
                      <p>{change.after.title}</p>
                      {change.after.url && (
                        <p className="text-xs">
                          <ExternalLink href={change.after.url} />
                        </p>
                      )}
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={undo.isPending}
                      onClick={() => undo.mutate(change.id)}
                    >
                      <Undo2 className="size-4" />
                      {t("actions.undo")}
                    </Button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      <p role="status">{message}</p>
    </div>
  );
}
