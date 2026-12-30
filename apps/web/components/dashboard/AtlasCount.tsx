"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import RelativeTime from "@/components/ui/relative-time";
import { useTranslation } from "@/lib/i18n/client";
import type { CountAnswer } from "@/server/atlasConverse";
import { CircleAlert, ExternalLink, LoaderCircle, X } from "lucide-react";

import type { CountPlan, CountRow, Status } from "@karakeep/db/atlasCount";

import { webLink } from "./atlasClient";
import AtlasItem, { StatusDot, StatusReason } from "./AtlasItem";
import { VerdictChip } from "./AtlasTake";

const STATUSES: Status[] = [
  "running",
  "stopped",
  "removed",
  "undeployed",
  "unknown",
];
const PAGE = 12;

const chipCls =
  "inline-flex min-h-8 items-center gap-1.5 rounded-full border bg-background px-3 py-1 text-xs font-medium hover:bg-muted";

/** The parts of a question that can be taken off again, one by one. */
function useChips(plan: CountPlan, to: CountAnswer["to"]) {
  const { t } = useTranslation();
  const month = (at: string) => new Date(at).toLocaleDateString();
  const chips: { key: string; label: string; off: Partial<CountPlan> }[] = [];
  const add = (key: string, label: string, off: Partial<CountPlan>) =>
    chips.push({ key, label, off });
  if (plan.homelab)
    add("homelab", t("atlas.count.homelab"), { homelab: false });
  for (const word of plan.topic)
    add(`topic:${word}`, word, {
      topic: plan.topic.filter((one) => one !== word),
    });
  if (plan.where)
    add("where", t("atlas.count.on", { name: plan.where }), { where: "" });
  for (const one of plan.opinions)
    add(`opinion:${one}`, t(`atlas.take.filter_${one}`), {
      opinions: plan.opinions.filter((other) => other !== one),
    });
  if (plan.starred)
    add("starred", t("atlas.count.starred"), { starred: false });
  if (plan.todo)
    add(
      "todo",
      t(plan.todo === "open" ? "atlas.count.open_todo" : "atlas.count.todo"),
      { todo: "" },
    );
  if (!plan.archived)
    add("archived", t("atlas.count.no_archived"), { archived: true });
  if (plan.since || plan.until)
    add(
      "when",
      plan.since && plan.until
        ? t("atlas.count.between", {
            from: month(plan.since),
            // The end isn't part of it.
            to: month(new Date(Date.parse(plan.until) - 1).toISOString()),
          })
        : plan.since
          ? t("atlas.count.since", { date: month(plan.since) })
          : t("atlas.count.before", { date: month(plan.until) }),
      { since: "", until: "" },
    );
  if (plan.like)
    add("like", t("atlas.count.like", { name: to?.title ?? "" }), { like: "" });
  if (plan.borderline)
    add("borderline", t("atlas.count.with_borderline"), { borderline: false });
  if (plan.group) add("group", t("atlas.count.grouped"), { group: "" });
  return chips;
}

function Row({
  row,
  number,
  onChanged,
  onFind,
}: {
  row: CountRow;
  number: number;
  onChanged: () => void;
  onFind: (title: string) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const url = webLink(row.url);
  return (
    <li className="space-y-1.5 py-3 text-sm [overflow-wrap:anywhere]">
      <div className="flex items-start gap-2.5">
        <span className="min-w-6 text-end tabular-nums text-muted-foreground">
          {number}.
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            {url ? (
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold hover:underline"
              >
                {row.title}{" "}
                <ExternalLink aria-hidden className="inline size-3" />
              </a>
            ) : (
              <span className="font-semibold">{row.title}</span>
            )}
            <span className="inline-flex items-center gap-1.5 text-xs">
              <StatusDot status={row.status} />
              {t(`atlas.status.${row.status}`)}
            </span>
            {row.verdict && <VerdictChip verdict={row.verdict} />}
          </div>
          {row.summary && (
            <p
              dir="auto"
              className="line-clamp-2 text-xs text-muted-foreground"
            >
              {row.summary}
            </p>
          )}
          {row.words && (
            <p dir="auto" className="text-xs">
              <q>{row.words}</q>
              {row.saidAt && (
                <span className="text-muted-foreground">
                  {" "}
                  <RelativeTime date={new Date(row.saidAt)} />
                </span>
              )}
            </p>
          )}
          <p className="text-xs">
            <StatusReason row={row} />
          </p>
          <button
            type="button"
            aria-expanded={open}
            className="py-1 text-xs font-medium underline underline-offset-2"
            onClick={() => setOpen(!open)}
          >
            {t(open ? "atlas.item.hide" : "atlas.count.why")}
          </button>
        </div>
      </div>
      {open && (
        <AtlasItem id={row.item} onChanged={onChanged} onFind={onFind} />
      )}
    </li>
  );
}

/**
 * An exact answer to how many or which. Every number opens the very items
 * behind it, and everything that narrows it down can be taken off again.
 */
export default function AtlasCount({
  answer,
  shown,
  busy,
  onPlan,
  onChanged,
  onFind,
}: {
  answer: CountAnswer;
  /** The order it was first listed in, which the numbers keep to. */
  shown: string[];
  busy: boolean;
  onPlan: (plan: CountPlan) => void;
  onChanged: () => void;
  onFind: (title: string) => void;
}) {
  const { t } = useTranslation();
  const [limit, setLimit] = useState(PAGE);
  const { plan, breakdown, total, matched, items } = answer;
  const chips = useChips(plan, answer.to);
  const only = plan.statuses;
  const has = (status: Status) => only.includes(status);
  const thing = t(
    plan.from === "network"
      ? "atlas.count.app"
      : plan.homelab
        ? "atlas.count.homelab_project"
        : "atlas.count.project",
    { count: matched },
  );

  const headline: string[] = [];
  if (plan.unit === "instances")
    headline.push(
      t("atlas.count.instances", { count: answer.instances }),
      t("atlas.count.across", { count: matched }),
    );
  else if (has("undeployed")) {
    headline.push(
      breakdown.undeployed
        ? t("atlas.count.undeployed", {
            count: breakdown.undeployed,
            thing: t(
              plan.homelab
                ? "atlas.count.homelab_project"
                : "atlas.count.project",
              { count: breakdown.undeployed },
            ),
          })
        : t("atlas.count.none_confirmed"),
    );
    if (breakdown.unknown)
      headline.push(
        t(
          breakdown.undeployed
            ? "atlas.count.another_unknown"
            : "atlas.count.unknown",
          { count: breakdown.unknown },
        ),
      );
    if (has("removed") && breakdown.removed)
      headline.push(t("atlas.count.removed", { count: breakdown.removed }));
  } else
    headline.push(
      only.length === 1 && only[0] !== "undeployed"
        ? t(`atlas.count.is_${only[0]}`, { count: matched, thing })
        : only.length
          ? t("atlas.count.with_status", {
              count: matched,
              thing,
              status: only
                .map((one) => t(`atlas.status.${one}`).toLocaleLowerCase())
                .join(` ${t("atlas.count.or")} `),
            })
          : t("atlas.count.total", { count: matched, thing }),
    );

  const read = answer.coverage.flatMap((one) => one.okAt ?? []).sort();
  const stale = answer.coverage.filter((one) => one.stale);
  const place = new Map(shown.map((item, index) => [item, index + 1]));
  const rows = [...items].sort(
    (a, b) => (place.get(a.item) ?? 1e6) - (place.get(b.item) ?? 1e6),
  );
  const visible = rows.slice(0, limit);
  const groups = answer.groups.length
    ? answer.groups.map(({ name, count }) => ({
        name,
        count,
        rows: rows.filter((row) => (row.category ?? "other") === name),
      }))
    : [{ name: "", count: rows.length, rows: visible }];
  const more: [string, boolean, Partial<CountPlan>][] = [
    [
      t(
        plan.unit === "instances"
          ? "atlas.count.as_projects"
          : "atlas.count.as_instances",
      ),
      // Nothing runs for what isn't deployed.
      !has("undeployed") &&
        (plan.homelab || !!plan.where || plan.from === "network"),
      { unit: plan.unit === "instances" ? "projects" : "instances" },
    ],
    [
      t("atlas.count.add_borderline", { count: answer.borderline }),
      plan.homelab && !plan.borderline && answer.borderline > 0,
      { borderline: true },
    ],
    [t("atlas.count.add_todo"), !plan.todo && total > 0, { todo: "any" }],
    [
      t("atlas.count.add_group"),
      !plan.group && matched > 1,
      { group: "category" },
    ],
  ];

  return (
    <div className="space-y-4" aria-busy={busy}>
      <p className="flex items-start gap-2 text-base leading-relaxed">
        <span>
          <strong className="font-semibold">{headline[0]}</strong>{" "}
          {headline.slice(1).join(" ")}
        </span>
        {busy && (
          <LoaderCircle
            aria-hidden
            className="mt-1 size-4 shrink-0 animate-spin text-muted-foreground"
          />
        )}
      </p>

      {total > 0 && (
        <div
          role="group"
          aria-label={t("atlas.count.by_status")}
          className="flex flex-wrap gap-1.5"
        >
          <button
            type="button"
            aria-pressed={!only.length}
            className={`${chipCls} aria-pressed:border-teal-700 aria-pressed:bg-teal-700 aria-pressed:text-white dark:aria-pressed:border-teal-600`}
            onClick={() => onPlan({ ...plan, statuses: [] })}
          >
            {t("atlas.count.all")} <b className="tabular-nums">{total}</b>
          </button>
          {STATUSES.filter((one) => breakdown[one] || has(one)).map((one) => (
            <button
              key={one}
              type="button"
              aria-pressed={has(one)}
              className={`${chipCls} aria-pressed:border-teal-700 aria-pressed:bg-teal-50 dark:aria-pressed:border-teal-500 dark:aria-pressed:bg-teal-950`}
              onClick={() => onPlan({ ...plan, statuses: [one] })}
            >
              <StatusDot status={one} />
              {t(`atlas.status.${one}`)}{" "}
              <b className="tabular-nums">{breakdown[one]}</b>
            </button>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        {chips.map((chip) => (
          <button
            key={chip.key}
            type="button"
            aria-label={t("atlas.count.take_off", { name: chip.label })}
            className={`${chipCls} bg-muted/60`}
            onClick={() => onPlan({ ...plan, ...chip.off })}
          >
            {chip.label}
            <X aria-hidden className="size-3" />
          </button>
        ))}
        {more
          .filter(([, useful]) => useful)
          .map(([label, , change]) => (
            <button
              key={label}
              type="button"
              className={`${chipCls} border-dashed text-muted-foreground`}
              onClick={() => onPlan({ ...plan, ...change })}
            >
              {label}
            </button>
          ))}
      </div>

      <div className="space-y-1 text-xs text-muted-foreground">
        {answer.to && (
          <p>
            {t(
              answer.guessed ? "atlas.count.alike" : "atlas.count.alternatives",
              { name: answer.to.title },
            )}
          </p>
        )}
        {plan.todo && answer.partial && <p>{t("atlas.count.partial")}</p>}
        {answer.coverage.length === 0 ? (
          <p>{t("atlas.count.no_inventory")}</p>
        ) : (
          <details>
            <summary className="cursor-pointer py-1">
              {read.length > 0 && (
                <>
                  {t("atlas.count.last_read")}{" "}
                  <RelativeTime date={new Date(read.at(-1)!)} />.{" "}
                </>
              )}
              {stale.length > 0 && (
                <span className="font-medium text-amber-800 dark:text-amber-300">
                  <CircleAlert aria-hidden className="inline size-3.5" />{" "}
                  {t("atlas.count.stale", { count: stale.length })}
                </span>
              )}
            </summary>
            <ul className="space-y-1 border-s ps-3 pt-1">
              {answer.coverage.map((one) => (
                <li key={one.scope}>
                  <span className="font-medium text-foreground">
                    {one.label}
                  </span>
                  {": "}
                  {one.okAt ? (
                    <RelativeTime date={new Date(one.okAt)} />
                  ) : (
                    t("atlas.count.never_read")
                  )}
                  {one.stale && ` · ${t("atlas.count.out_of_date")}`}
                  {one.problem && ` · ${one.problem}`}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>

      {groups.map((group) => (
        <div key={group.name}>
          {group.name && (
            <h3 className="pt-1 text-sm font-semibold capitalize">
              {group.name}{" "}
              <span className="font-normal text-muted-foreground">
                {group.count}
              </span>
            </h3>
          )}
          <ol className="divide-y">
            {group.rows.map((row) => (
              <Row
                key={row.item}
                row={row}
                number={place.get(row.item) ?? 0}
                onChanged={onChanged}
                onFind={onFind}
              />
            ))}
          </ol>
        </div>
      ))}
      {!answer.groups.length && rows.length > limit && (
        <Button
          size="sm"
          variant="outline"
          onClick={() => setLimit(limit + PAGE * 2)}
        >
          {t("atlas.count.show_more", { count: rows.length - limit })}
        </Button>
      )}

      {total > 0 && answer.id && (
        <p className="border-t pt-3 text-xs text-muted-foreground">
          {t("atlas.count.follow_up")}
        </p>
      )}
    </div>
  );
}
