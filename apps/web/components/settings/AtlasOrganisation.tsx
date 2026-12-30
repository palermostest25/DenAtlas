"use client";

import { useEffect, useRef, useState } from "react";
import { atlasRequest, webLink } from "@/components/dashboard/atlasClient";
import { Said } from "@/components/dashboard/AtlasTake";
import { Button } from "@/components/ui/button";
import { FullPageSpinner } from "@/components/ui/full-page-spinner";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import RelativeTime from "@/components/ui/relative-time";
import { Switch } from "@/components/ui/switch";
import { useTranslation } from "@/lib/i18n/client";
import type { ItemDetail, OrganisationView } from "@/server/atlasConverse";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, LoaderCircle, Pause, Play } from "lucide-react";

import type { Match } from "@karakeep/db/atlasProjects";

import {
  settingsHelpClass,
  SettingsRow,
  SettingsRows,
  SettingsSection,
} from "./SettingsPage";

const queryKey = ["atlas-organisation"];
/** Small enough that pausing takes effect at once. */
const BATCH = 10;
const PAGE = 25;

type View = OrganisationView & {
  outcome?: { ok?: boolean; applied?: number };
};

function Side({ side }: { side: Match["a"] }) {
  const { t } = useTranslation();
  const url = webLink(side.url);
  return (
    <span className="min-w-0 [overflow-wrap:anywhere]">
      {url ? (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium underline-offset-2 hover:underline"
        >
          {side.title}
        </a>
      ) : (
        <span className="font-medium">{side.title}</span>
      )}{" "}
      <span className="text-xs text-muted-foreground">
        {t("atlas.item.sources", { count: side.sources })}
      </span>
    </span>
  );
}

function MatchRow({
  match,
  before,
  children,
}: {
  match: Match;
  before?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  // GitHub's number for a repository says nothing to anyone.
  const detail = match.detail?.replace(/^(?:\w+:\d+$|\w+:(?!\/))/, "");
  return (
    <li className="flex items-start gap-3 py-3 text-sm">
      {before}
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <Side side={match.b} />
          <ArrowRight
            aria-label={t("atlas.org.joins")}
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <Side side={match.a} />
        </div>
        <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {match.reason}
          {detail && ` · ${detail}`}
        </p>
        <div className="flex flex-wrap gap-2 pt-0.5">{children}</div>
      </div>
    </li>
  );
}

/** Settings → Organisation: what belongs together, and how to change that. */
export default function AtlasOrganisation() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [limits, setLimits] = useState({ sure: PAGE, unsure: PAGE });
  const [run, setRun] = useState<{
    ids: string[];
    done: number;
    joined: number;
    paused: boolean;
  }>();
  const paused = useRef(false);
  const [rule, setRule] = useState({ tag: "", action: "rename", becomes: "" });

  const { data, isError, refetch } = useQuery<View>({
    queryKey,
    gcTime: 0,
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.github.running ? 3000 : false,
    queryFn: ({ signal }) => atlasRequest("organisation", undefined, signal),
  });
  // Leaving the page stops after the current batch. The rest stays listed.
  useEffect(
    () => () => {
      paused.current = true;
    },
    [],
  );

  const change = useMutation({
    mutationFn: (body: { action: string } & Record<string, unknown>) =>
      atlasRequest<View>("organisation", body),
    onSuccess: (view) => client.setQueryData(queryKey, view),
  });
  const mark = useMutation({
    mutationFn: (body: { action: string } & Record<string, unknown>) =>
      atlasRequest<ItemDetail>("mark", body),
    onSuccess: () => refetch(),
  });

  async function apply(ids: string[], done = 0, joined = 0) {
    paused.current = false;
    let total = joined;
    setRun({ ids, done, joined, paused: false });
    for (let at = done; at < ids.length; at += BATCH) {
      if (paused.current) {
        setRun({ ids, done: at, joined: total, paused: true });
        return;
      }
      try {
        const view = await change.mutateAsync({
          action: "apply",
          ids: ids.slice(at, at + BATCH),
        });
        total += view.outcome?.applied ?? 0;
      } catch {
        setRun({ ids, done: at, joined: total, paused: true });
        return;
      }
      setRun({
        ids,
        done: Math.min(ids.length, at + BATCH),
        joined: total,
        paused: false,
      });
    }
  }

  if (isError)
    return (
      <SettingsSection title={t("atlas.org.duplicates")}>
        <p className="text-sm">{t("atlas.org.load_error")}</p>
        <Button size="sm" variant="outline" onClick={() => void refetch()}>
          {t("actions.retry")}
        </Button>
      </SettingsSection>
    );
  if (!data) return <FullPageSpinner />;

  const { settings, scan, matches, github } = data;
  const sure = matches.filter((one) => one.sure);
  const unsure = matches.filter((one) => !one.sure);
  const chosen = sure.filter((one) => !skipped.has(one.id));
  const running = !!run && !run.paused && run.done < run.ids.length;
  const busy = change.isPending || mark.isPending || running;
  const failed =
    change.isError || mark.isError || change.data?.outcome?.ok === false;
  const button = (
    label: string,
    body: { action: string } & Record<string, unknown>,
  ) => (
    <Button
      size="sm"
      variant="outline"
      disabled={busy}
      onClick={() => change.mutate(body)}
    >
      {label}
    </Button>
  );

  return (
    <>
      {failed && (
        <p role="alert" className="text-sm text-destructive">
          {t("atlas.item.change_error")}
        </p>
      )}
      <SettingsSection
        title={t("atlas.org.duplicates")}
        description={t("atlas.org.duplicates_hint")}
      >
        <SettingsRows>
          <SettingsRow
            inline
            label={t("atlas.org.group")}
            description={t("atlas.org.group_hint")}
          >
            <Switch
              aria-label={t("atlas.org.group")}
              checked={settings.group}
              disabled={busy}
              onCheckedChange={(group) =>
                change.mutate({ action: "settings", group })
              }
            />
          </SettingsRow>
          <SettingsRow
            inline
            label={t("atlas.org.enrich")}
            description={t("atlas.org.enrich_hint")}
          >
            <Switch
              aria-label={t("atlas.org.enrich")}
              checked={settings.enrich}
              disabled={busy}
              onCheckedChange={(enrich) =>
                change.mutate({ action: "settings", enrich })
              }
            />
          </SettingsRow>
        </SettingsRows>
      </SettingsSection>

      <SettingsSection
        title={t("atlas.org.preview")}
        count={sure.length || undefined}
        description={
          scan.at ? (
            <>
              {t("atlas.org.looked", { count: scan.looked ?? 0 })}{" "}
              <RelativeTime date={new Date(scan.at)} />
            </>
          ) : (
            t("atlas.org.preview_hint")
          )
        }
        action={
          <Button
            size="sm"
            variant={scan.at ? "outline" : "default"}
            disabled={busy}
            onClick={() => change.mutate({ action: "scan" })}
          >
            {change.isPending && change.variables?.action === "scan" && (
              <LoaderCircle aria-hidden className="size-4 animate-spin" />
            )}
            {t(scan.at ? "atlas.org.preview_again" : "atlas.org.preview_start")}
          </Button>
        }
      >
        {run && (
          <div className="space-y-2" role="status">
            <Progress value={(run.done / run.ids.length) * 100} />
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <span>
                {t("atlas.org.progress", {
                  done: run.done,
                  total: run.ids.length,
                })}
                {run.done > run.joined &&
                  ` ${t("atlas.org.not_joined", { count: run.done - run.joined })}`}
              </span>
              {running ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    paused.current = true;
                  }}
                >
                  <Pause aria-hidden className="size-4" />
                  {t("atlas.org.pause")}
                </Button>
              ) : (
                run.done < run.ids.length && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void apply(run.ids, run.done, run.joined)}
                  >
                    <Play aria-hidden className="size-4" />
                    {t("atlas.org.resume")}
                  </Button>
                )
              )}
            </div>
          </div>
        )}
        {sure.length > 0 ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  className="size-4"
                  checked={chosen.length === sure.length}
                  disabled={running}
                  onChange={(event) =>
                    setSkipped(
                      new Set(
                        event.target.checked ? [] : sure.map((one) => one.id),
                      ),
                    )
                  }
                />
                {t("atlas.org.chosen", {
                  count: chosen.length,
                  total: sure.length,
                })}
              </label>
              <Button
                size="sm"
                disabled={busy || !chosen.length}
                onClick={() => void apply(chosen.map((one) => one.id))}
              >
                {t("atlas.org.apply", {
                  count: chosen.length,
                })}
              </Button>
            </div>
            <p className={settingsHelpClass}>
              {t("atlas.org.affected", {
                before: new Set(
                  chosen.flatMap((one) => [one.a.item, one.b.item]),
                ).size,
                sources: [
                  ...new Map(
                    chosen
                      .flatMap((one) => [one.a, one.b])
                      .map((side) => [side.item, side.sources]),
                  ).values(),
                ].reduce((sum, one) => sum + one, 0),
              })}
            </p>
            <ul className="divide-y">
              {sure.slice(0, limits.sure).map((match) => (
                <MatchRow
                  key={match.id}
                  match={match}
                  before={
                    <input
                      type="checkbox"
                      className="mt-1 size-4 shrink-0"
                      aria-label={`${match.b.title} → ${match.a.title}`}
                      checked={!skipped.has(match.id)}
                      disabled={running}
                      onChange={(event) => {
                        const next = new Set(skipped);
                        if (event.target.checked) next.delete(match.id);
                        else next.add(match.id);
                        setSkipped(next);
                      }}
                    />
                  }
                >
                  {button(t("atlas.org.separate"), {
                    action: "separate",
                    id: match.id,
                  })}
                </MatchRow>
              ))}
            </ul>
            {sure.length > limits.sure && (
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  setLimits({ ...limits, sure: limits.sure + PAGE * 2 })
                }
              >
                {t("atlas.count.show_more", {
                  count: sure.length - limits.sure,
                })}
              </Button>
            )}
          </>
        ) : (
          scan.at && (
            <p className="text-sm text-muted-foreground">
              {t("atlas.org.no_matches")}
            </p>
          )
        )}
      </SettingsSection>

      {unsure.length > 0 && (
        <SettingsSection
          title={t("atlas.org.review")}
          count={unsure.length}
          description={t("atlas.org.review_hint")}
        >
          <ul className="divide-y">
            {unsure.slice(0, limits.unsure).map((match) => (
              <MatchRow key={match.id} match={match}>
                {button(t("atlas.org.same"), {
                  action: "apply",
                  ids: [match.id],
                })}
                {button(t("atlas.org.separate"), {
                  action: "separate",
                  id: match.id,
                })}
              </MatchRow>
            ))}
          </ul>
          {unsure.length > limits.unsure && (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                setLimits({ ...limits, unsure: limits.unsure + PAGE * 2 })
              }
            >
              {t("atlas.count.show_more", {
                count: unsure.length - limits.unsure,
              })}
            </Button>
          )}
        </SettingsSection>
      )}

      <SettingsSection
        title={t("atlas.org.github")}
        description={
          github.total
            ? t("atlas.org.github_read", {
                read: github.read,
                total: github.total,
              })
            : t("atlas.org.github_none")
        }
        action={
          <Button
            size="sm"
            variant="outline"
            disabled={
              busy || github.running || !settings.enrich || !github.total
            }
            onClick={() => change.mutate({ action: "refresh" })}
          >
            {github.running && (
              <LoaderCircle aria-hidden className="size-4 animate-spin" />
            )}
            {t("atlas.org.refresh")}
          </Button>
        }
      >
        {(github.problem || github.waitUntil) && (
          <p className="text-sm">
            {github.waitUntil
              ? t("atlas.org.github_waiting", {
                  time: new Date(github.waitUntil).toLocaleTimeString(),
                })
              : github.problem}
          </p>
        )}
      </SettingsSection>

      {data.review.length > 0 && (
        <SettingsSection
          title={t("atlas.org.take_review")}
          count={data.review.length}
          description={t("atlas.org.take_review_hint")}
        >
          <ul className="divide-y">
            {data.review.map((one) => (
              <li key={one.id} className="space-y-2 py-3 text-sm">
                <ul className="text-sm">
                  <Said statement={one} />
                </ul>
                <div className="flex flex-wrap gap-2">
                  {one.items.map((about) => (
                    <Button
                      key={about.item}
                      size="sm"
                      variant="outline"
                      className="h-auto max-w-full whitespace-normal py-1.5 text-start"
                      disabled={busy}
                      onClick={() =>
                        mark.mutate({
                          action: "settle",
                          id: one.id,
                          item: about.item,
                        })
                      }
                    >
                      {about.title}
                    </Button>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </SettingsSection>
      )}

      {data.reactions.length > 0 && (
        <SettingsSection
          title={t("atlas.org.older")}
          count={data.reactions.length}
          description={t("atlas.org.older_hint")}
        >
          <ul className="divide-y">
            {data.reactions.map((one) => (
              <li
                key={one.item}
                className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 text-sm"
              >
                <div className="min-w-0 flex-1 basis-60 space-y-1 [overflow-wrap:anywhere]">
                  <p className="font-medium">{one.title}</p>
                  <p dir="auto">
                    <q>{one.words}</q>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {one.source} ·{" "}
                    {new Date(one.createdAt).toLocaleDateString()}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() =>
                    mark.mutate({
                      action: "rate",
                      requestId: crypto.randomUUID(),
                      item: one.item,
                      parts: one.parts.map(({ value, scope, versus }) => ({
                        ...(value !== undefined && { value }),
                        ...(scope && { scope }),
                        ...(versus && { versus }),
                      })),
                      words: one.words,
                      saidAt: one.createdAt,
                    })
                  }
                >
                  {t("atlas.org.save_as", {
                    reaction:
                      one.parts
                        .flatMap(({ value }) =>
                          value ? t(`atlas.take.${value}`) : [],
                        )
                        .join(", ") || t("atlas.org.a_note"),
                  })}
                </Button>
              </li>
            ))}
          </ul>
        </SettingsSection>
      )}

      <SettingsSection
        title={t("atlas.org.tags")}
        description={t("atlas.org.tags_hint")}
      >
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            change.mutate(
              {
                action: "tag",
                tag: rule.tag,
                becomes:
                  rule.action === "rename"
                    ? rule.becomes
                    : rule.action === "keep"
                      ? rule.tag
                      : null,
              },
              {
                onSuccess: () =>
                  setRule({ tag: "", action: rule.action, becomes: "" }),
              },
            );
          }}
        >
          <Input
            list="atlas-tags"
            className="h-9 w-full sm:w-44"
            aria-label={t("atlas.org.tag")}
            placeholder={t("atlas.org.tag")}
            maxLength={40}
            value={rule.tag}
            onChange={(event) => setRule({ ...rule, tag: event.target.value })}
          />
          <datalist id="atlas-tags">
            {data.tags.map((tag) => (
              <option key={tag.name}>{tag.name}</option>
            ))}
          </datalist>
          <select
            className="h-9 rounded-md border bg-background px-2 text-sm"
            aria-label={t("atlas.org.tag_action")}
            value={rule.action}
            onChange={(event) =>
              setRule({ ...rule, action: event.target.value })
            }
          >
            <option value="rename">{t("atlas.org.tag_rename")}</option>
            <option value="keep">{t("atlas.org.tag_keep")}</option>
            <option value="drop">{t("atlas.org.tag_drop")}</option>
          </select>
          {rule.action === "rename" && (
            <Input
              list="atlas-tags"
              className="h-9 w-full sm:w-44"
              aria-label={t("atlas.org.tag_new")}
              placeholder={t("atlas.org.tag_new")}
              maxLength={40}
              value={rule.becomes}
              onChange={(event) =>
                setRule({ ...rule, becomes: event.target.value })
              }
            />
          )}
          <Button
            size="sm"
            type="submit"
            className="h-9"
            disabled={
              busy ||
              !rule.tag.trim() ||
              (rule.action === "rename" && !rule.becomes.trim())
            }
          >
            {t("actions.save")}
          </Button>
        </form>
        {data.rules.length > 0 && (
          <ul className="divide-y">
            {data.rules.map(({ tag, becomes }) => (
              <li
                key={tag}
                className="flex items-center justify-between gap-3 py-2 text-sm"
              >
                <span className="[overflow-wrap:anywhere]">
                  {becomes === null
                    ? t("atlas.org.rule_drop", { tag })
                    : becomes === tag
                      ? t("atlas.org.rule_keep", { tag })
                      : t("atlas.org.rule_rename", { tag, becomes })}
                </span>
                {button(t("actions.remove"), {
                  action: "tag",
                  tag,
                  forget: true,
                })}
              </li>
            ))}
          </ul>
        )}
      </SettingsSection>

      {data.changes.length > 0 && (
        <SettingsSection
          title={t("atlas.org.changes")}
          description={t("atlas.org.changes_hint")}
        >
          <ul className="divide-y">
            {data.changes.map((one) => (
              <li
                key={one.id}
                className="flex items-center justify-between gap-3 py-2 text-sm"
              >
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {one.title}{" "}
                  <span className="text-xs text-muted-foreground">
                    {one.kind === "auto" && `${t("atlas.org.by_itself")} · `}
                    <RelativeTime date={new Date(one.createdAt)} />
                  </span>
                </span>
                {one.undoneAt ? (
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {t("atlas.org.undone")}
                  </span>
                ) : (
                  button(t("actions.undo"), { action: "undo", id: one.id })
                )}
              </li>
            ))}
          </ul>
        </SettingsSection>
      )}

      {data.separate.length > 0 && (
        <SettingsSection
          title={t("atlas.org.kept_apart")}
          count={data.separate.length}
          description={t("atlas.org.kept_apart_hint")}
        >
          <ul className="divide-y">
            {data.separate.map((match) => (
              <li
                key={match.id}
                className="flex items-center justify-between gap-3 py-2 text-sm"
              >
                <span className="min-w-0">
                  <Side side={match.a} /> {" · "} <Side side={match.b} />
                </span>
                {button(t("atlas.org.allow"), {
                  action: "allow",
                  id: match.id,
                })}
              </li>
            ))}
          </ul>
        </SettingsSection>
      )}
    </>
  );
}
