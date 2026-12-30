"use client";

import { useState } from "react";
import type { ReactNode } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import RelativeTime from "@/components/ui/relative-time";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useTranslation } from "@/lib/i18n/client";
import { ruleProblem } from "@/lib/todoistRules";
import type { Example, ImportConfig } from "@/server/atlasTodoistRules";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CircleCheck,
  LoaderCircle,
  RefreshCw,
  Trash2,
  TriangleAlert,
} from "lucide-react";

import type { Plan, Preview, Status } from "./api";
import { removeAt, replaceAt, request, STATUS_KEY } from "./api";
import { ExternalLink, firstChoice, PlanChooser, PlanView } from "./PlanView";
import Repairs from "./Repairs";
import Rules, { mapOf, Select, useRuleText } from "./Rules";

function Part({
  title,
  open,
  children,
}: {
  title: string;
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <details className="group border-t py-3" open={open}>
      <summary className="cursor-pointer font-medium">{title}</summary>
      <div className="pt-3">{children}</div>
    </details>
  );
}

function NumberField(props: {
  label: string;
  value: number;
  min: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="grid content-start gap-1">
      {props.label}
      <Input
        key={props.value}
        type="number"
        inputMode="numeric"
        min={props.min}
        max={3600}
        defaultValue={props.value}
        onBlur={(e) => {
          const value = Math.round(Number(e.target.value));
          props.onChange(Math.min(3600, Math.max(props.min, value || 0)));
        }}
      />
    </label>
  );
}

function ReviewTask({
  task,
  config,
  refresh,
}: {
  task: Status["review"][number];
  config: ImportConfig;
  refresh: () => void;
}) {
  const { t } = useTranslation();
  const plan = task.plan ?? { resources: [], questions: [] };
  const [choice, setChoice] = useState(() => firstChoice(plan));
  const [note, setNote] = useState<string | null>(null);
  const [complete, setComplete] = useState(true);
  const [remember, setRemember] = useState(false);
  const words = [
    task.title,
    task.words?.description,
    ...(task.words?.comments ?? []).map((comment) => comment.text),
  ]
    .filter(Boolean)
    .join("\n");
  const said = (task.words?.comments ?? [])
    .map((comment) => comment.text)
    .filter((text) => text && !/https?:/.test(text))
    .join("\n");
  const act = useMutation({
    mutationFn: async (action: "save" | "retry" | "skip") => {
      if (action !== "save") return request({ action, taskId: task.taskId });
      if (remember && note === null && choice.corrections.length) {
        const names = new Set(
          choice.corrections.map(({ name }) => name.toLowerCase()),
        );
        await request({
          action: "config",
          config: {
            ...config,
            overrides: [
              ...config.overrides.filter(
                ({ name }) => !names.has(name.toLowerCase()),
              ),
              ...choice.corrections,
            ],
          },
        });
      }
      return request({
        action: "save",
        taskId: task.taskId,
        decision: {
          resources: note === null ? choice.resources : [],
          note: note ?? "",
          complete,
        },
      });
    },
    onSuccess: refresh,
  });
  const failed =
    task.reason === "save_failed" || task.reason === "complete_failed"
      ? task.reason
      : null;
  return (
    <li className="space-y-3 py-4 first:pt-0">
      <div>
        <p className="font-medium">{task.title}</p>
        <p className="text-xs">
          <ExternalLink href={task.url} text={t("atlas.auto.open_task")} />
        </p>
      </div>
      {failed ? (
        <p>{t(`atlas.auto.reason_${failed}`)}</p>
      ) : note === null ? (
        <PlanChooser
          id={task.taskId}
          plan={plan}
          note={said}
          onChange={setChoice}
        />
      ) : (
        <Textarea
          rows={4}
          aria-label={t("atlas.auto.note")}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      )}
      {!failed && (
        <div className="grid gap-2">
          <label className="flex gap-2">
            <input
              type="checkbox"
              className="mt-0.5 size-4 shrink-0"
              checked={complete}
              onChange={(e) => setComplete(e.target.checked)}
            />
            {t("atlas.auto.then_complete")}
          </label>
          {note === null && choice.corrections.length > 0 && (
            <label className="flex gap-2">
              <input
                type="checkbox"
                className="mt-0.5 size-4 shrink-0"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
              />
              {t("atlas.auto.remember")}
            </label>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {failed ? (
          <Button
            type="button"
            size="sm"
            disabled={act.isPending}
            onClick={() => act.mutate("retry")}
          >
            {t("actions.retry")}
          </Button>
        ) : (
          <>
            <Button
              type="button"
              size="sm"
              disabled={
                act.isPending || (note === null ? !choice.ready : !note.trim())
              }
              onClick={() => act.mutate("save")}
            >
              {t(note === null ? "atlas.auto.save_it" : "atlas.auto.save_note")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setNote(note === null ? words : null)}
            >
              {t(note === null ? "atlas.auto.as_note" : "atlas.auto.as_link")}
            </Button>
          </>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={act.isPending}
          onClick={() => act.mutate("skip")}
        >
          {t("atlas.auto.skip")}
        </Button>
      </div>
      {act.isError && <p role="alert">{t("atlas.auto.failed")}</p>}
    </li>
  );
}

function ExampleCard({
  example,
  onChange,
  onRemove,
}: {
  example: Example;
  onChange: (example: Example) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const run = useMutation({
    mutationFn: () =>
      request<Plan>({
        action: "example",
        title: example.title,
        description: example.description,
        comments: example.comments,
      }),
  });
  const { original, id: _id, enabled: _enabled, ...now } = example;
  const changed = JSON.stringify(now) !== JSON.stringify(original);
  return (
    <details className="rounded-lg border p-3">
      <summary className="cursor-pointer">
        <span className={example.enabled ? "" : "text-muted-foreground"}>
          {example.title || t("atlas.auto.example_new")}
        </span>
        {example.expected && (
          <span className="mt-1 block text-xs text-muted-foreground">
            {example.expected}
          </span>
        )}
      </summary>
      <div className="mt-3 grid gap-3">
        <label className="grid gap-1">
          {t("atlas.auto.task")}
          <Input
            value={example.title}
            maxLength={500}
            onChange={(e) => onChange({ ...example, title: e.target.value })}
          />
        </label>
        <label className="grid gap-1">
          {t("atlas.auto.description")}
          <Textarea
            rows={2}
            value={example.description}
            maxLength={4000}
            onChange={(e) =>
              onChange({ ...example, description: e.target.value })
            }
          />
        </label>
        <label className="grid gap-1">
          {t("atlas.auto.comments")}
          <Textarea
            rows={2}
            value={example.comments.join("\n")}
            onChange={(e) =>
              onChange({
                ...example,
                comments: e.target.value
                  ? e.target.value.slice(0, 4000).split("\n").slice(0, 20)
                  : [],
              })
            }
          />
        </label>
        <label className="grid gap-1">
          {t("atlas.auto.expected")}
          <Input
            value={example.expected}
            maxLength={500}
            onChange={(e) => onChange({ ...example, expected: e.target.value })}
          />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={
              run.isPending || !example.enabled || !example.title.trim()
            }
            onClick={() => run.mutate()}
          >
            {run.isPending && <LoaderCircle className="size-4 animate-spin" />}
            {t("atlas.auto.try_it")}
          </Button>
          {changed && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => onChange({ ...example, ...original })}
            >
              {t("atlas.auto.reset")}
            </Button>
          )}
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label={t("actions.remove")}
            onClick={onRemove}
          >
            <Trash2 className="size-4" />
          </Button>
          <label className="ms-auto flex items-center gap-2">
            <Switch
              checked={example.enabled}
              onCheckedChange={(enabled) => onChange({ ...example, enabled })}
            />
            {t("atlas.auto.example_on")}
          </label>
        </div>
        {run.data && <PlanView plan={run.data} />}
        {run.isError && <p role="alert">{t("atlas.auto.failed")}</p>}
      </div>
    </details>
  );
}

function Settings({ status }: { status: Status }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const ruleText = useRuleText();
  const [draft, setDraft] = useState<ImportConfig | null>(null);
  const [asking, setAsking] = useState(false);
  const config = draft ?? status.config;
  const { map, review, activity } = status;
  const refresh = () => void client.invalidateQueries({ queryKey: STATUS_KEY });
  const edit = (part: Partial<ImportConfig>) =>
    setDraft({ ...config, ...part });

  // Whatever is on screen is what gets used, so changes are saved first.
  const store = async () => {
    if (draft || !status.saved) {
      await request({ action: "config", config });
      await client.invalidateQueries({ queryKey: STATUS_KEY });
      setDraft(null);
    }
  };
  const save = useMutation({ mutationFn: store });
  const preview = useMutation({
    mutationFn: async () => {
      await store();
      return request<Preview>({ action: "preview" });
    },
  });
  const sync = useMutation({
    mutationFn: async () => {
      await store();
      await request({ action: "sync" });
    },
    onSettled: () => {
      refresh();
      void client.invalidateQueries({ queryKey: ["atlas"] });
    },
  });
  const turn = useMutation({
    mutationFn: async (to: "include" | "future" | "off") => {
      if (to === "off") return request({ action: "disable" });
      await store();
      return request({ action: "enable", existing: to });
    },
    onSuccess: () => {
      setAsking(false);
      refresh();
    },
  });
  const { enabled } = status.config;
  const active = config.rules.filter((rule) => rule.enabled);
  const broken = active.some((rule) => ruleProblem(rule, mapOf(map)));
  const error = status.connection ?? status.error;
  const busy =
    save.isPending || preview.isPending || sync.isPending || turn.isPending;
  const failed =
    save.isError || preview.isError || sync.isError || turn.isError;
  const rulesById = new Map(status.config.rules.map((rule) => [rule.id, rule]));

  if (status.connection === "account")
    return (
      <div className="space-y-3">
        <Problem code="account" />
        <Button
          type="button"
          variant="outline"
          onClick={async () => {
            await request({ action: "disable" });
            await request({
              action: "config",
              config: {
                ...status.config,
                account: status.account,
                rules: [],
              },
            });
            refresh();
          }}
        >
          {t("atlas.auto.use_account")}
        </Button>
      </div>
    );

  return (
    <div className="space-y-4">
      <div className="space-y-1">
        <p>
          {active.length
            ? t("atlas.auto.summary", {
                rules: active
                  .map(ruleText)
                  .join(` ${t("atlas.auto.join_any")} `),
              })
            : t("atlas.auto.summary_none")}
        </p>
        <p className="text-muted-foreground">
          {t(`atlas.auto.summary_${config.after}`)}
        </p>
      </div>

      {error ? (
        <Problem code={error} />
      ) : broken ? (
        <Problem code="rule" />
      ) : (
        enabled &&
        status.okAt && (
          <p className="flex gap-2 text-muted-foreground">
            <CircleCheck className="mt-0.5 size-4 shrink-0 text-teal-700 dark:text-teal-300" />
            <span>
              {t("atlas.auto.checked")}{" "}
              <RelativeTime date={new Date(status.okAt)} />
            </span>
          </p>
        )
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={busy || !!status.connection}
          onClick={() => preview.mutate()}
        >
          {preview.isPending && (
            <LoaderCircle className="size-4 animate-spin" />
          )}
          {t("atlas.auto.preview")}
        </Button>
        {enabled && (
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => sync.mutate()}
          >
            <RefreshCw
              className={sync.isPending ? "size-4 animate-spin" : "size-4"}
            />
            {t("atlas.auto.sync")}
          </Button>
        )}
      </div>

      <label className="flex items-center gap-3 rounded-lg border p-3 font-medium">
        <Switch
          checked={enabled || asking}
          disabled={busy || (!enabled && (!active.length || !!error))}
          onCheckedChange={(on) => {
            if (on) {
              setAsking(true);
              preview.mutate();
            } else if (enabled) turn.mutate("off");
            else setAsking(false);
          }}
        />
        {t(enabled ? "atlas.auto.is_on" : "atlas.auto.turn_on")}
      </label>

      {asking && !enabled && (
        <div className="space-y-3 rounded-lg border p-3">
          <p>
            {preview.data
              ? t("atlas.auto.choose", {
                  count: preview.data.tasks.filter((task) => !task.excluded)
                    .length,
                })
              : t("atlas.loading")}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={busy}
              onClick={() => turn.mutate("include")}
            >
              {t("atlas.auto.include")}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => turn.mutate("future")}
            >
              {t("atlas.auto.future")}
            </Button>
          </div>
        </div>
      )}
      {failed && <p role="alert">{t("atlas.auto.failed")}</p>}

      {preview.data && (
        <section className="space-y-3">
          <h4 className="font-medium">
            {t("atlas.auto.preview_found", {
              count: preview.data.tasks.length,
            })}
          </h4>
          {preview.data.tasks.length > 0 && (
            <p className="text-muted-foreground">
              {t("atlas.auto.preview_hint")}
            </p>
          )}
          <ul className="divide-y">
            {preview.data.tasks.map((task) => {
              const rule = rulesById.get(task.ruleId);
              return (
                <li key={task.taskId} className="space-y-2 py-4 first:pt-0">
                  <p>
                    <ExternalLink href={task.url} text={task.title} />
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {[
                      rule && t("atlas.auto.matched", { rule: ruleText(rule) }),
                      task.excluded
                        ? t(`atlas.auto.excluded_${task.excluded}`)
                        : t(
                            `atlas.auto.will_${
                              task.plan?.questions.length ? "ask" : task.after
                            }`,
                          ),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {task.plan && <PlanView plan={task.plan} />}
                </li>
              );
            })}
          </ul>
          {preview.data.more && <p>{t("atlas.auto.preview_more")}</p>}
        </section>
      )}

      <div>
        {review.length > 0 && (
          <Part title={t("atlas.auto.review", { count: review.length })} open>
            {!enabled && (
              <p className="mb-3 text-muted-foreground">
                {t("atlas.auto.review_off")}
              </p>
            )}
            <ul className="divide-y">
              {review.map((task) => (
                <ReviewTask
                  key={task.taskId + task.updatedAt}
                  task={task}
                  config={status.config}
                  refresh={refresh}
                />
              ))}
            </ul>
          </Part>
        )}
        {activity.length > 0 && (
          <Part title={t("atlas.auto.activity")}>
            <ul className="divide-y">
              {activity.map((task) => (
                <li key={task.taskId} className="space-y-1 py-3 first:pt-0">
                  <p>
                    <ExternalLink href={task.url} text={task.title} />
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {task.reason
                      ? t(`atlas.auto.reason_${task.reason}`)
                      : task.status !== "review" &&
                        task.status !== "ignored" &&
                        t(`atlas.auto.status_${task.status}`)}{" "}
                    · <RelativeTime date={new Date(task.updatedAt)} />
                  </p>
                  {task.saved.map((item) => (
                    <p key={item.evidenceId} className="text-xs">
                      →{" "}
                      {item.bookmarkId ? (
                        <Link
                          href={`/dashboard/preview/${item.bookmarkId}`}
                          className="text-teal-800 underline-offset-4 hover:underline dark:text-teal-300"
                        >
                          {item.title}
                        </Link>
                      ) : (
                        <ExternalLink href={item.url!} text={item.title} />
                      )}
                    </p>
                  ))}
                  {task.status === "skipped" && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() =>
                        void request({
                          action: "retry",
                          taskId: task.taskId,
                        }).finally(refresh)
                      }
                    >
                      {t("atlas.auto.import_anyway")}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </Part>
        )}
        <Part title={t("atlas.auto.rules")}>
          <Rules config={config} map={map} onChange={setDraft} />
        </Part>
        <Part title={t("atlas.auto.options")}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              label={t("atlas.auto.after")}
              value={config.after}
              onChange={(after) =>
                edit({ after: after as ImportConfig["after"] })
              }
            >
              <option value="complete">{t("atlas.auto.after_complete")}</option>
              <option value="keep">{t("atlas.auto.after_keep")}</option>
              <option value="review">{t("atlas.auto.after_review")}</option>
            </Select>
            <NumberField
              label={t("atlas.auto.grace")}
              value={config.grace}
              min={0}
              onChange={(grace) => grace !== config.grace && edit({ grace })}
            />
            <NumberField
              label={t("atlas.auto.every")}
              value={config.every}
              min={60}
              onChange={(every) => every !== config.every && edit({ every })}
            />
            <label className="grid content-start gap-1">
              {t("atlas.auto.searxng")}
              <Input
                type="url"
                inputMode="url"
                value={config.searxng}
                placeholder="https://search.example"
                disabled={!config.lookup}
                onChange={(e) => edit({ searxng: e.target.value })}
              />
            </label>
            {(["lookup", "ai"] as const).map((name) => (
              <label key={name} className="flex gap-3 sm:col-span-2">
                <Switch
                  className="mt-0.5"
                  checked={config[name]}
                  onCheckedChange={(on) => edit({ [name]: on })}
                />
                {t(`atlas.auto.use_${name}`)}
              </label>
            ))}
          </div>
        </Part>
        {config.overrides.length > 0 && (
          <Part title={t("atlas.auto.corrections")}>
            <p className="mb-3 text-muted-foreground">
              {t("atlas.auto.corrections_hint")}
            </p>
            <ul className="divide-y">
              {config.overrides.map((item, index) => (
                <li
                  key={item.name}
                  className="flex items-start gap-2 py-2 first:pt-0"
                >
                  <div className="min-w-0 flex-1">
                    <p>
                      {item.name}
                      {item.title && item.title !== item.name
                        ? ` → ${item.title}`
                        : ""}
                    </p>
                    {item.url && (
                      <p className="text-xs">
                        <ExternalLink href={item.url} />
                      </p>
                    )}
                  </div>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    aria-label={t("actions.remove")}
                    onClick={() =>
                      edit({ overrides: removeAt(config.overrides, index) })
                    }
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </li>
              ))}
            </ul>
          </Part>
        )}
        <Part title={t("atlas.auto.examples")}>
          <div className="space-y-3">
            <p className="text-muted-foreground">
              {t("atlas.auto.examples_hint")}
            </p>
            {config.examples.map((example, index) => (
              <ExampleCard
                key={example.id}
                example={example}
                onChange={(next) =>
                  edit({ examples: replaceAt(config.examples, index, next) })
                }
                onRemove={() =>
                  edit({ examples: removeAt(config.examples, index) })
                }
              />
            ))}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={config.examples.length >= 30}
              onClick={() => {
                const blank = {
                  title: "",
                  description: "",
                  comments: [],
                  expected: "",
                };
                edit({
                  examples: [
                    ...config.examples,
                    {
                      id: crypto.randomUUID(),
                      enabled: true,
                      ...blank,
                      original: blank,
                    },
                  ],
                });
              }}
            >
              {t("atlas.auto.example_add")}
            </Button>
          </div>
        </Part>
        <Part title={t("atlas.auto.repair")}>
          <Repairs />
        </Part>
      </div>

      {draft && (
        <div className="sticky bottom-3 flex flex-wrap items-center gap-2 rounded-lg border bg-background p-3 shadow-md">
          <span className="me-auto">{t("atlas.auto.unsaved")}</span>
          <Button
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={() => setDraft(null)}
          >
            {t("atlas.auto.discard")}
          </Button>
          <Button type="button" disabled={busy} onClick={() => save.mutate()}>
            {t("actions.save")}
          </Button>
        </div>
      )}
    </div>
  );
}

type ProblemCode =
  | NonNullable<Status["connection"]>
  | NonNullable<Status["error"]>
  | "rule";

function Problem({ code }: { code: ProblemCode }) {
  const { t } = useTranslation();
  return (
    <p role="alert" className="flex gap-2 text-amber-800 dark:text-amber-300">
      <TriangleAlert className="mt-0.5 size-4 shrink-0" />
      {t(`atlas.auto.error_${code}`)}
    </p>
  );
}

/** Saves chosen to-dos here by themselves. Part of the Todoist settings. */
export default function TodoistImport() {
  const { t } = useTranslation();
  const { data, isError, refetch } = useQuery({
    queryKey: STATUS_KEY,
    queryFn: () => request<Status>(),
    refetchInterval: 20_000,
  });
  return (
    <section className="mx-4 space-y-3 border-t py-5 text-sm">
      <h3 className="text-base font-semibold">{t("atlas.auto.heading")}</h3>
      {data ? (
        <Settings status={data} />
      ) : isError ? (
        <Button type="button" variant="outline" onClick={() => void refetch()}>
          {t("actions.retry")}
        </Button>
      ) : (
        <p>{t("atlas.loading")}</p>
      )}
    </section>
  );
}
