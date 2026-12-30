"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useTranslation } from "@/lib/i18n/client";
import type { Decision } from "@/server/atlasTodoistImport";
import type { Override } from "@/server/atlasResolve";
import { CircleHelp, Pencil } from "lucide-react";

import type { Plan } from "./api";
import { replaceAt } from "./api";

export function ExternalLink({ href, text }: { href: string; text?: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="break-all text-teal-800 underline-offset-4 hover:underline dark:text-teal-300"
    >
      {text ?? href}
    </a>
  );
}

/** What a task would become, to read. */
export function PlanView({ plan }: { plan: Plan }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-3">
      {plan.resources.map((item) => (
        <div key={item.url} className="space-y-1">
          <p className="font-medium">{item.title}</p>
          <p className="text-xs">
            <ExternalLink href={item.url} />
          </p>
          {item.description && (
            <p className="text-muted-foreground">{item.description}</p>
          )}
          {item.note && (
            <p className="whitespace-pre-line border-s-2 ps-3">{item.note}</p>
          )}
          <p className="text-xs text-muted-foreground">
            {[
              t(item.existing ? "atlas.auto.adds_to" : "atlas.auto.saves_new", {
                title: item.existing?.title,
              }),
              t(`atlas.auto.how_${item.how}`),
              ...item.tags.map((tag) => `#${tag}`),
            ].join(" · ")}
          </p>
        </div>
      ))}
      {plan.questions.map((question) => (
        <Asks key={question.code + question.name} question={question} />
      ))}
    </div>
  );
}

function Asks({ question }: { question: Plan["questions"][number] }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-1">
      <p className="flex gap-2 font-medium">
        <CircleHelp className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
        {t(`atlas.auto.ask_${question.code}`, { name: question.name })}
      </p>
      {question.candidates.length > 0 && (
        <ul className="space-y-1 ps-6 text-xs">
          {question.candidates.map((item) => (
            <li key={item.url}>
              <ExternalLink href={item.url} />{" "}
              <span className="text-muted-foreground">{item.from}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

type Item = Decision["resources"][number];

function Editable({
  item,
  onChange,
}: {
  item: Item;
  onChange: (item: Item) => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  if (!editing)
    return (
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-start gap-2">
          <p className="min-w-0 flex-1 font-medium">{item.title}</p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setEditing(true)}
          >
            <Pencil className="size-3.5" />
            {t("actions.edit")}
          </Button>
        </div>
        <p className="text-xs">
          <ExternalLink href={item.url} />
        </p>
        {item.description && (
          <p className="text-muted-foreground">{item.description}</p>
        )}
        {item.note && (
          <p className="whitespace-pre-line border-s-2 ps-3">{item.note}</p>
        )}
      </div>
    );
  return (
    <div className="grid min-w-0 flex-1 gap-3">
      <label className="grid gap-1">
        {t("atlas.auto.title")}
        <Input
          value={item.title}
          maxLength={160}
          onChange={(e) => onChange({ ...item, title: e.target.value })}
        />
      </label>
      <label className="grid gap-1">
        {t("atlas.auto.link")}
        <Input
          type="url"
          inputMode="url"
          value={item.url}
          onChange={(e) => onChange({ ...item, url: e.target.value })}
        />
      </label>
      <label className="grid gap-1">
        {t("atlas.auto.what_it_is")}
        <Textarea
          rows={2}
          value={item.description}
          maxLength={600}
          onChange={(e) => onChange({ ...item, description: e.target.value })}
        />
      </label>
      <label className="grid gap-1">
        {t("atlas.auto.your_note")}
        <Textarea
          rows={2}
          value={item.note}
          onChange={(e) => onChange({ ...item, note: e.target.value })}
        />
      </label>
    </div>
  );
}

export interface Choice {
  resources: Item[];
  /** Links the owner picked by name, which can be used again. */
  corrections: Override[];
  ready: boolean;
}

const empty: Pick<Item, "description" | "note" | "tags"> = {
  description: "",
  note: "",
  tags: [],
};

/** What a task would become, to correct and choose from. */
export function PlanChooser({
  id,
  plan,
  note = "",
  onChange,
}: {
  id: string;
  plan: Plan;
  /** The owner's own words, for something picked here. */
  note?: string;
  onChange: (choice: Choice) => void;
}) {
  const { t } = useTranslation();
  const [items, setItems] = useState(() =>
    plan.resources.map(({ title, url, description, note, tags }) => ({
      on: true,
      item: { title, url, description, note, tags },
    })),
  );
  const [picks, setPicks] = useState(() =>
    plan.questions.map(({ name }) => ({
      pick: "",
      item: { ...empty, title: name, url: "", note },
    })),
  );

  function update(nextItems: typeof items, nextPicks: typeof picks) {
    setItems(nextItems);
    setPicks(nextPicks);
    const chosen = nextPicks.flatMap(({ pick, item }, index) =>
      pick && item.url.trim()
        ? [{ item, name: plan.questions[index].name }]
        : [],
    );
    const resources = [
      ...nextItems.filter(({ on }) => on).map(({ item }) => item),
      ...chosen.map(({ item }) => item),
    ].map((item) => ({ ...item, title: item.title.trim() || item.url }));
    onChange({
      resources,
      corrections: chosen
        .filter(({ name }) => name)
        .map(({ item, name }) => ({
          name,
          url: item.url,
          title: item.title,
          description: item.description,
          tags: item.tags,
        })),
      ready:
        resources.length > 0 &&
        resources.every(({ url }) => /^https?:\/\/\S+$/i.test(url.trim())),
    });
  }

  return (
    <div className="space-y-4">
      {items.map(({ on, item }, index) => (
        <div key={index} className="flex gap-3">
          <input
            type="checkbox"
            className="mt-1 size-4 shrink-0"
            checked={on}
            aria-label={item.title}
            onChange={(e) =>
              update(
                replaceAt(items, index, { item, on: e.target.checked }),
                picks,
              )
            }
          />
          <Editable
            item={item}
            onChange={(next) =>
              update(replaceAt(items, index, { on, item: next }), picks)
            }
          />
        </div>
      ))}
      {plan.questions.map((question, index) => {
        const { pick, item } = picks[index];
        const linkLabel = t(
          question.candidates.length
            ? "atlas.auto.other_link"
            : "atlas.auto.link",
        );
        const choose = (pick: string, next: Item) =>
          update(items, replaceAt(picks, index, { pick, item: next }));
        return (
          <fieldset key={index} className="space-y-2">
            <legend className="flex gap-2 font-medium">
              <CircleHelp className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
              {t(`atlas.auto.ask_${question.code}`, { name: question.name })}
            </legend>
            {question.candidates.map((candidate) => (
              <label key={candidate.url} className="flex gap-3">
                <input
                  type="radio"
                  className="mt-1 size-4 shrink-0"
                  name={`${id}-${index}`}
                  checked={pick === candidate.url}
                  onChange={() =>
                    choose(candidate.url, {
                      ...item,
                      title: candidate.title,
                      url: candidate.url,
                      description: candidate.description,
                    })
                  }
                />
                <span className="min-w-0">
                  <span className="font-medium">{candidate.title}</span>{" "}
                  <span className="text-xs text-muted-foreground">
                    {candidate.from}
                  </span>
                  <span className="block text-xs">
                    <ExternalLink href={candidate.url} />
                  </span>
                  {candidate.description && (
                    <span className="block text-muted-foreground">
                      {candidate.description}
                    </span>
                  )}
                </span>
              </label>
            ))}
            <div className="flex gap-3">
              {question.candidates.length > 0 && (
                <input
                  type="radio"
                  className="mt-3 size-4 shrink-0"
                  name={`${id}-${index}`}
                  aria-label={t("atlas.auto.other_link")}
                  checked={pick === "other"}
                  onChange={() => choose("other", { ...item, url: "" })}
                />
              )}
              <div className="grid flex-1 gap-2 sm:grid-cols-[1fr_2fr]">
                <Input
                  value={pick === "other" || !pick ? item.title : ""}
                  maxLength={160}
                  placeholder={t("atlas.auto.title")}
                  aria-label={t("atlas.auto.title")}
                  onChange={(e) =>
                    choose("other", {
                      ...item,
                      title: e.target.value,
                      url: pick === "other" ? item.url : "",
                    })
                  }
                />
                <Input
                  type="url"
                  inputMode="url"
                  value={pick === "other" ? item.url : ""}
                  placeholder={linkLabel}
                  aria-label={linkLabel}
                  onChange={(e) =>
                    choose("other", { ...item, url: e.target.value })
                  }
                />
              </div>
            </div>
          </fieldset>
        );
      })}
    </div>
  );
}

/** The choice before anything was touched. */
export function firstChoice(plan: Plan): Choice {
  return {
    resources: plan.resources.map(
      ({ title, url, description, note, tags }) => ({
        title,
        url,
        description,
        note,
        tags,
      }),
    ),
    corrections: [],
    ready: plan.resources.length > 0,
  };
}
