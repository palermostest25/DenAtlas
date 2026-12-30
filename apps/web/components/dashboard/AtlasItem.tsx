"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import RelativeTime from "@/components/ui/relative-time";
import { useTranslation } from "@/lib/i18n/client";
import { cn } from "@/lib/utils";
import type { ItemDetail } from "@/server/atlasConverse";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, LoaderCircle, Search } from "lucide-react";

import { useDebounce } from "@karakeep/shared-react/hooks/use-debounce";
import type { CountRow, InstanceRow, Status } from "@karakeep/db/atlasCount";

import { atlasRequest, webLink } from "./atlasClient";
import AtlasTake from "./AtlasTake";

const DOTS: Record<Status, string> = {
  running: "bg-emerald-600 dark:bg-emerald-400",
  stopped: "bg-amber-500 dark:bg-amber-400",
  removed: "bg-rose-600 dark:bg-rose-400",
  undeployed: "bg-sky-600 dark:bg-sky-400",
  unknown: "border-2 border-muted-foreground",
};

export function StatusDot({ status }: { status: Status }) {
  return (
    <span
      aria-hidden
      className={cn("size-2.5 shrink-0 rounded-full", DOTS[status])}
    />
  );
}

/** Why an item counts as running, undeployed or anything else. */
export function StatusReason({
  row,
}: {
  row: Pick<CountRow, "reason" | "asOf">;
}) {
  const { t } = useTranslation();
  return (
    <span>
      {t(`atlas.because.${row.reason}`)}
      {row.asOf && (
        <>
          {" "}
          <span className="text-muted-foreground">
            (<RelativeTime date={new Date(row.asOf)} />)
          </span>
        </>
      )}
    </span>
  );
}

function Instances({ rows }: { rows: InstanceRow[] }) {
  const { t } = useTranslation();
  return (
    <ul className="space-y-1">
      {rows.map((one) => {
        const url = webLink(one.url);
        const status = (
          ["running", "stopped", "removed"].includes(one.state)
            ? one.state
            : "unknown"
        ) as Status;
        return (
          <li
            key={one.evidenceId}
            className="flex flex-wrap items-center gap-x-2 gap-y-0.5"
          >
            <StatusDot status={status} />
            {url ? (
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium underline underline-offset-2"
              >
                {one.title}
              </a>
            ) : (
              <span className="font-medium">{one.title}</span>
            )}
            <span className="text-muted-foreground">
              {[t(`atlas.status.${status}`), one.place, one.source]
                .filter(Boolean)
                .join(" · ")}
              {one.seenAt && (
                <>
                  {" · "}
                  {t("atlas.item.seen")}{" "}
                  <RelativeTime date={new Date(one.seenAt)} />
                </>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

interface Option {
  id: string;
  title: string;
  detail: string;
}

/** Finds another saved item, or something that runs at home, to link to. */
function Picker({
  label,
  instances = false,
  except,
  busy,
  onPick,
  onClose,
}: {
  label: string;
  instances?: boolean;
  except: string;
  busy: boolean;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [term, setTerm] = useState("");
  const words = useDebounce(term.trim(), 250);
  const { data, isFetching, isError } = useQuery({
    queryKey: ["atlas-pick", instances, words],
    enabled: instances || !!words,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }): Promise<Option[]> => {
      const query = encodeURIComponent(words);
      if (instances) {
        const reply = await atlasRequest<{
          instances: {
            item: string;
            title: string;
            state: string | null;
            place: string | null;
          }[];
        }>(`instances=${query}`, undefined, signal);
        return reply.instances.map(({ item, title, state, place }) => ({
          id: item,
          title,
          detail: [state, place].filter(Boolean).join(" · "),
        }));
      }
      const reply = await atlasRequest<{
        records: ItemDetail["record"][];
      }>(`q=${query}&limit=10`, undefined, signal);
      return reply.records
        .filter((one) => one.evidenceId !== null)
        .map(({ id, title, source, url }) => ({
          id,
          title,
          detail: url ?? source,
        }));
    },
  });
  const options = data?.filter((one) => one.id !== except);
  return (
    <div className="space-y-2 rounded-lg border bg-background p-2.5">
      <Input
        autoFocus
        type="search"
        className="h-9 text-sm"
        aria-label={label}
        placeholder={label}
        value={term}
        onChange={(event) => setTerm(event.target.value)}
        startIcon={
          isFetching ? (
            <LoaderCircle aria-hidden className="size-4 animate-spin" />
          ) : (
            <Search aria-hidden className="size-4 text-muted-foreground" />
          )
        }
      />
      <ul className="max-h-52 overflow-auto">
        {options?.map((one, index) => (
          <li key={`${one.id}:${index}`}>
            <button
              type="button"
              disabled={busy}
              onClick={() => onPick(one.id)}
              className="flex min-h-9 w-full flex-wrap items-center gap-x-2 rounded-md px-2 py-1 text-start hover:bg-muted"
            >
              <span className="font-medium">{one.title}</span>
              <span className="min-w-0 truncate text-muted-foreground">
                {one.detail}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {(isError || options?.length === 0) && (
        <p className="text-muted-foreground">
          {t(isError ? "atlas.item.error" : "atlas.item.nothing_found")}
        </p>
      )}
      <Button size="sm" variant="ghost" onClick={onClose}>
        {t("actions.cancel")}
      </Button>
    </div>
  );
}

const linkCls =
  "py-1 font-medium underline underline-offset-2 disabled:opacity-60";

/**
 * Everything known about one item: what the owner thinks of it, whether it
 * runs at home, what it's related to and every source it was saved from.
 */
export default function AtlasItem({
  id,
  onChanged,
  onFind,
}: {
  id: string;
  /** After anything changed, so lists and counts can catch up. */
  onChanged: () => void;
  onFind?: (title: string) => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const queryKey = ["atlas-item", id];
  const [picking, setPicking] = useState<"instance" | "same">();
  const { data, isError, refetch } = useQuery({
    queryKey,
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) =>
      atlasRequest<ItemDetail>(
        `item=${encodeURIComponent(id)}`,
        undefined,
        signal,
      ),
  });
  const show = (detail: ItemDetail | null) => {
    if (detail) client.setQueryData(queryKey, detail);
    else void refetch();
    onChanged();
  };
  const change = useMutation({
    mutationFn: ({
      to,
      ...body
    }: { to: "mark" | "organisation" } & Record<string, unknown>) =>
      atlasRequest<
        ItemDetail | { undone: boolean } | { outcome: { ok?: boolean } }
      >(to, body),
    onSuccess: (reply) => {
      setPicking(undefined);
      show("record" in reply ? reply : null);
    },
  });

  if (isError)
    return (
      <div className="space-y-2 rounded-xl border bg-muted/30 p-3 text-xs">
        <p>{t("atlas.item.error")}</p>
        <Button size="sm" variant="outline" onClick={() => void refetch()}>
          {t("actions.retry")}
        </Button>
      </div>
    );
  if (!data)
    return (
      <p className="flex items-center gap-2 p-3 text-xs text-muted-foreground">
        <LoaderCircle aria-hidden className="size-4 animate-spin" />
        {t("atlas.item.loading")}
      </p>
    );

  const { record, status, marks, related } = data;
  const item = record.id;
  const sources = record.sources ?? [];
  const placed = marks.find((one) => one.kind === "homelab");
  // An article or a game has nothing to say about being deployed.
  const deployable =
    status &&
    (status.fit > 0 || status.status !== "unknown" || marks.length > 0);
  const mark = (kind: "deploy" | "homelab", value: string) =>
    change.mutate({
      to: "mark",
      action: "mark",
      requestId: crypto.randomUUID(),
      item,
      kind,
      value,
    });
  const failed =
    change.isError ||
    (change.data &&
      "outcome" in change.data &&
      change.data.outcome.ok === false);

  return (
    <div
      className="space-y-4 rounded-xl border bg-muted/30 p-3 text-xs sm:p-4"
      aria-busy={change.isPending}
    >
      <AtlasTake
        item={item}
        opinions={data.opinions}
        onChange={show}
        onReload={() => void refetch()}
      />

      {status && (
        <section className="space-y-2 border-t pt-3">
          <h4 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
            {t("atlas.item.at_home")}
            {deployable && (
              <Badge variant="outline" className="gap-1.5 bg-background">
                <StatusDot status={status.status} />
                {t(`atlas.status.${status.status}`)}
              </Badge>
            )}
          </h4>
          {deployable ? (
            <>
              <p>
                <StatusReason row={status} />
              </p>
              {status.instances.length > 0 && (
                <Instances rows={status.instances} />
              )}
              <p className="text-muted-foreground">
                {t(
                  placed
                    ? placed.value === "in"
                      ? "atlas.item.you_included"
                      : "atlas.item.you_excluded"
                    : status.fit === 2
                      ? "atlas.item.counts"
                      : status.fit === 1
                        ? "atlas.item.may_count"
                        : "atlas.item.does_not_count",
                )}
                {!placed && status.fitWhy ? ` ${status.fitWhy}` : ""}
              </p>
            </>
          ) : (
            <p className="text-muted-foreground">
              {t("atlas.item.does_not_count")} {status.fitWhy}
            </p>
          )}
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {deployable &&
              status.status !== "running" &&
              !marks.some((one) => one.kind === "deploy") && (
                <button
                  type="button"
                  className={linkCls}
                  disabled={change.isPending}
                  onClick={() => mark("deploy", "undeployed")}
                >
                  {t("atlas.item.mark_undeployed")}
                </button>
              )}
            {deployable && (
              <button
                type="button"
                className={linkCls}
                onClick={() => setPicking("instance")}
              >
                {t("atlas.item.link_instance")}
              </button>
            )}
            {!placed && (
              <button
                type="button"
                className={linkCls}
                disabled={change.isPending}
                onClick={() => mark("homelab", status.fit === 2 ? "out" : "in")}
              >
                {t(
                  status.fit === 2
                    ? "atlas.item.exclude"
                    : "atlas.item.include",
                )}
              </button>
            )}
          </div>
          {picking === "instance" && (
            <Picker
              instances
              label={t("atlas.item.find_instance")}
              except={item}
              busy={change.isPending}
              onClose={() => setPicking(undefined)}
              onPick={(other) =>
                change.mutate({
                  to: "organisation",
                  action: "link",
                  item,
                  other,
                })
              }
            />
          )}
          {marks.map((one) => (
            <p key={one.id} className="flex flex-wrap items-center gap-x-2">
              <span>
                {t(
                  one.kind === "deploy"
                    ? "atlas.item.marked_undeployed"
                    : one.value === "in"
                      ? "atlas.item.marked_in"
                      : "atlas.item.marked_out",
                )}{" "}
                <RelativeTime date={new Date(one.createdAt)} />
              </span>
              <button
                type="button"
                className={linkCls}
                disabled={change.isPending}
                onClick={() =>
                  change.mutate({
                    to: "mark",
                    action: "undo",
                    requestId: one.requestId,
                  })
                }
              >
                {t("actions.undo")}
              </button>
            </p>
          ))}
        </section>
      )}

      {related.length > 0 && (
        <section className="space-y-2 border-t pt-3">
          <h4 className="text-sm font-semibold">{t("atlas.item.related")}</h4>
          <ul className="space-y-1.5">
            {related.map((one) => {
              const url = webLink(one.url);
              const kind = one.kind.replace(/ /g, "_");
              return (
                <li
                  key={`${one.item}:${one.kind}`}
                  className="flex flex-wrap items-center gap-x-2 gap-y-0.5"
                >
                  <button
                    type="button"
                    className="text-start font-medium underline underline-offset-2"
                    onClick={() => onFind?.(one.title)}
                  >
                    {one.title}
                  </button>
                  {url && (
                    <a
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={t("atlas.item.open", { title: one.title })}
                    >
                      <ExternalLink aria-hidden className="size-3.5" />
                    </a>
                  )}
                  <span className="text-muted-foreground">
                    {t(
                      `atlas.relation.${kind}${one.back ? "_back" : ""}` as "atlas.relation.similar",
                    )}
                    {one.why && ` · ${one.why}`}
                  </span>
                  {!one.confirmed && (
                    <button
                      type="button"
                      className={linkCls}
                      disabled={change.isPending}
                      onClick={() =>
                        change.mutate({
                          to: "organisation",
                          action: "relate",
                          item: one.back ? one.item : item,
                          other: one.back ? item : one.item,
                          kind:
                            one.kind === "similar" ? "related to" : one.kind,
                          on: true,
                        })
                      }
                    >
                      {t("actions.confirm")}
                    </button>
                  )}
                  {one.kind !== "similar" && (
                    <button
                      type="button"
                      className={linkCls}
                      disabled={change.isPending}
                      onClick={() =>
                        change.mutate({
                          to: "organisation",
                          action: "relate",
                          item: one.back ? one.item : item,
                          other: one.back ? item : one.item,
                          kind: one.kind,
                          on: false,
                        })
                      }
                    >
                      {t("actions.remove")}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section className="space-y-2 border-t pt-3">
        <h4 className="text-sm font-semibold">
          {t("atlas.item.sources", { count: sources.length })}
        </h4>
        <ul className="space-y-2">
          {sources.map((one) => {
            const url = webLink(one.url);
            return (
              <li key={one.evidenceId} className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-x-2">
                  {url ? (
                    <a
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium underline underline-offset-2"
                    >
                      {one.title}
                    </a>
                  ) : (
                    <span className="font-medium">{one.title}</span>
                  )}
                  <span className="text-muted-foreground">
                    {t(`atlas.role.${one.role}` as "atlas.role.note")} ·{" "}
                    {one.source} ·{" "}
                    <RelativeTime date={new Date(one.createdAt)} />
                  </span>
                </div>
                {(one.reason || one.why) && (
                  <p className="text-muted-foreground" dir="auto">
                    {[one.reason, one.why].filter(Boolean).join(" · ")}
                  </p>
                )}
                {data.grouped && (
                  <div className="flex flex-wrap gap-x-4">
                    {one.evidenceId !== record.evidenceId && (
                      <button
                        type="button"
                        className={linkCls}
                        disabled={change.isPending}
                        onClick={() =>
                          change.mutate({
                            to: "organisation",
                            action: "lead",
                            evidenceId: one.evidenceId,
                          })
                        }
                      >
                        {t("atlas.item.lead")}
                      </button>
                    )}
                    <button
                      type="button"
                      className={linkCls}
                      disabled={change.isPending}
                      onClick={() =>
                        change.mutate({
                          to: "organisation",
                          action: "take_out",
                          evidenceId: one.evidenceId,
                        })
                      }
                    >
                      {t("atlas.item.take_out")}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {picking === "same" ? (
          <Picker
            label={t("atlas.item.find_same")}
            except={item}
            busy={change.isPending}
            onClose={() => setPicking(undefined)}
            onPick={(other) =>
              change.mutate({ to: "organisation", action: "link", item, other })
            }
          />
        ) : (
          <button
            type="button"
            className={linkCls}
            onClick={() => setPicking("same")}
          >
            {t("atlas.item.same_as")}
          </button>
        )}
      </section>

      {failed && (
        <p role="alert" className="text-destructive">
          {t("atlas.item.change_error")}
        </p>
      )}
    </div>
  );
}
