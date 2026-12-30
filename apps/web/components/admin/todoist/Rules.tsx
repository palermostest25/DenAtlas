"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useTranslation } from "@/lib/i18n/client";
import { ruleProblem } from "@/lib/todoistRules";
import type { ImportConfig, Rule } from "@/server/atlasTodoistRules";
import { ArrowDown, ArrowUp, Plus, Trash2, TriangleAlert } from "lucide-react";

import { useBookmarkLists } from "@karakeep/shared-react/hooks/lists";

import type { Status } from "./api";
import { removeAt, replaceAt } from "./api";

const newRule = (): Rule => ({
  id: crypto.randomUUID(),
  name: "",
  enabled: true,
  match: "all",
  projectId: "",
  projectName: "",
  sectionId: "",
  sectionName: "",
  labelId: "",
  labelName: "",
  priority: 0,
  words: [],
  wholeProject: false,
  except: { labels: [], words: [], sectionIds: [] },
  after: "default",
  listId: "",
  tags: [],
});

export function Select(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <label className="grid content-start gap-1">
      {props.label}
      <select
        className="w-full min-w-0 rounded-lg border bg-background p-2"
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
      >
        {props.children}
      </select>
    </label>
  );
}

/** Words with commas between, turned into a list when leaving the field. */
export function Words(props: {
  label: string;
  value: string[];
  max?: number;
  onChange: (value: string[]) => void;
}) {
  const text = props.value.join(", ");
  return (
    <label className="grid content-start gap-1">
      {props.label}
      <Input
        key={text}
        defaultValue={text}
        onBlur={(e) => {
          const next = [
            ...new Set(
              e.target.value
                .split(",")
                .map((word) => word.trim().slice(0, 40))
                .filter(Boolean),
            ),
          ].slice(0, props.max ?? 20);
          if (next.join() !== props.value.join()) props.onChange(next);
        }}
      />
    </label>
  );
}

/** A rule in words, such as "Home → Add to Atlas". */
export function useRuleText() {
  const { t } = useTranslation();
  return (rule: Rule) => {
    const place = [rule.projectName, rule.sectionName]
      .filter(Boolean)
      .join(" → ");
    const parts = [
      place,
      rule.labelName && `@${rule.labelName}`,
      rule.priority && t("atlas.auto.priority_is", { level: rule.priority }),
      rule.words.length &&
        t("atlas.auto.words_are", { words: rule.words.join(", ") }),
    ].filter(Boolean);
    return (
      rule.name ||
      parts.join(` ${t(`atlas.auto.join_${rule.match}`)} `) ||
      t("atlas.auto.new_rule")
    );
  };
}

export function mapOf(map: Status["map"]) {
  return {
    labels: map.labels,
    projects: map.projects.map(({ id, name, personal }) => ({
      id,
      name,
      is_shared: !personal,
    })),
    sections: map.sections.map(({ id, name, projectId }) => ({
      id,
      name,
      project_id: projectId,
    })),
  };
}

export default function Rules({
  config,
  map,
  onChange,
}: {
  config: ImportConfig;
  map: Status["map"];
  onChange: (config: ImportConfig) => void;
}) {
  const { t } = useTranslation();
  const text = useRuleText();
  const { data: lists } = useBookmarkLists();
  const { rules } = config;
  const set = (next: Rule[]) => onChange({ ...config, rules: next });
  const projects = map.projects.filter((project) => project.personal);

  return (
    <div className="space-y-3">
      <p className="text-muted-foreground">{t("atlas.auto.rules_hint")}</p>
      {rules.map((rule, index) => {
        const problem = ruleProblem(rule, mapOf(map));
        const change = (part: Partial<Rule>) =>
          set(replaceAt(rules, index, { ...rule, ...part }));
        const swap = (other: number) =>
          set(replaceAt(replaceAt(rules, index, rules[other]), other, rule));
        const sections = map.sections.filter(
          (section) => section.projectId === rule.projectId,
        );
        return (
          <details
            key={rule.id}
            className="rounded-lg border p-3"
            open={problem === "empty" || undefined}
          >
            <summary className="cursor-pointer">
              <span className={rule.enabled ? "" : "text-muted-foreground"}>
                {index + 1}. {text(rule)}
                {!rule.enabled && ` · ${t("atlas.auto.paused")}`}
              </span>
              {problem && (
                <span className="mt-1 flex gap-2 text-amber-800 dark:text-amber-300">
                  <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                  {t(`atlas.auto.problem_${problem}`)}
                </span>
              )}
            </summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <Select
                label={t("atlas.auto.project")}
                value={rule.projectId}
                onChange={(id) =>
                  change({
                    projectId: id,
                    projectName:
                      projects.find((project) => project.id === id)?.name ?? "",
                    sectionId: "",
                    sectionName: "",
                    wholeProject: false,
                  })
                }
              >
                <option value="">{t("atlas.auto.any_project")}</option>
                {rule.projectId &&
                  !projects.some(({ id }) => id === rule.projectId) && (
                    <option value={rule.projectId}>{rule.projectName}</option>
                  )}
                {projects.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </Select>
              {rule.projectId && (
                <Select
                  label={t("atlas.auto.section")}
                  value={rule.sectionId}
                  onChange={(id) =>
                    change({
                      sectionId: id,
                      sectionName:
                        sections.find((section) => section.id === id)?.name ??
                        "",
                    })
                  }
                >
                  <option value="">{t("atlas.auto.no_section")}</option>
                  {rule.sectionId &&
                    !sections.some(({ id }) => id === rule.sectionId) && (
                      <option value={rule.sectionId}>{rule.sectionName}</option>
                    )}
                  {sections.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </Select>
              )}
              <Select
                label={t("atlas.auto.label")}
                value={rule.labelId}
                onChange={(id) =>
                  change({
                    labelId: id,
                    labelName:
                      map.labels.find((label) => label.id === id)?.name ?? "",
                  })
                }
              >
                <option value="">{t("atlas.auto.any")}</option>
                {rule.labelId &&
                  !map.labels.some(({ id }) => id === rule.labelId) && (
                    <option value={rule.labelId}>{rule.labelName}</option>
                  )}
                {map.labels.map(({ id, name }) => (
                  <option key={id} value={id}>
                    @{name}
                  </option>
                ))}
              </Select>
              <Select
                label={t("atlas.auto.priority")}
                value={String(rule.priority)}
                onChange={(value) => change({ priority: Number(value) })}
              >
                <option value="0">{t("atlas.auto.any")}</option>
                {[1, 2, 3, 4].map((level) => (
                  <option key={level} value={level}>
                    P{level}
                  </option>
                ))}
              </Select>
              <Words
                label={t("atlas.auto.words")}
                value={rule.words}
                onChange={(words) => change({ words })}
              />
              <Select
                label={t("atlas.auto.match")}
                value={rule.match}
                onChange={(match) => change({ match: match as Rule["match"] })}
              >
                <option value="all">{t("atlas.auto.match_all")}</option>
                <option value="any">{t("atlas.auto.match_any")}</option>
              </Select>
              {rule.projectId && !rule.sectionId && (
                <label className="flex gap-2 sm:col-span-2">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 shrink-0"
                    checked={rule.wholeProject}
                    onChange={(e) => change({ wholeProject: e.target.checked })}
                  />
                  {t("atlas.auto.whole_project")}
                </label>
              )}
              <Words
                label={t("atlas.auto.except_words")}
                value={rule.except.words}
                onChange={(words) =>
                  change({ except: { ...rule.except, words } })
                }
              />
              <Words
                label={t("atlas.auto.except_labels")}
                value={rule.except.labels}
                onChange={(labels) =>
                  change({
                    except: {
                      ...rule.except,
                      labels: labels.map((name) => name.replace(/^@/, "")),
                    },
                  })
                }
              />
              {rule.projectId && !rule.sectionId && sections.length > 0 && (
                <fieldset className="space-y-1 sm:col-span-2">
                  <legend>{t("atlas.auto.except_sections")}</legend>
                  {sections.map(({ id, name }) => (
                    <label key={id} className="flex gap-2">
                      <input
                        type="checkbox"
                        className="mt-0.5 size-4 shrink-0"
                        checked={rule.except.sectionIds.includes(id)}
                        onChange={(e) =>
                          change({
                            except: {
                              ...rule.except,
                              sectionIds: e.target.checked
                                ? [...rule.except.sectionIds, id]
                                : rule.except.sectionIds.filter(
                                    (other) => other !== id,
                                  ),
                            },
                          })
                        }
                      />
                      {name}
                    </label>
                  ))}
                </fieldset>
              )}
              <Select
                label={t("atlas.auto.collection")}
                value={rule.listId}
                onChange={(listId) => change({ listId })}
              >
                <option value="">{t("atlas.auto.no_collection")}</option>
                {lists?.data
                  .filter((list) => list.type === "manual")
                  .map((list) => (
                    <option key={list.id} value={list.id}>
                      {list.icon} {list.name}
                    </option>
                  ))}
              </Select>
              <Words
                label={t("atlas.auto.add_tags")}
                value={rule.tags}
                max={10}
                onChange={(tags) => change({ tags })}
              />
              <Select
                label={t("atlas.auto.after")}
                value={rule.after}
                onChange={(after) => change({ after: after as Rule["after"] })}
              >
                <option value="default">{t("atlas.auto.after_default")}</option>
                <option value="complete">
                  {t("atlas.auto.after_complete")}
                </option>
                <option value="keep">{t("atlas.auto.after_keep")}</option>
                <option value="review">{t("atlas.auto.after_review")}</option>
              </Select>
              <label className="grid content-start gap-1">
                {t("atlas.auto.name")}
                <Input
                  value={rule.name}
                  maxLength={80}
                  onChange={(e) => change({ name: e.target.value })}
                />
              </label>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <label className="me-auto flex items-center gap-2">
                <Switch
                  checked={rule.enabled}
                  onCheckedChange={(enabled) => change({ enabled })}
                />
                {t("atlas.auto.use_rule")}
              </label>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={!index}
                aria-label={t("atlas.auto.move_up")}
                onClick={() => swap(index - 1)}
              >
                <ArrowUp className="size-4" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                disabled={index === rules.length - 1}
                aria-label={t("atlas.auto.move_down")}
                onClick={() => swap(index + 1)}
              >
                <ArrowDown className="size-4" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("actions.remove")}
                onClick={() => set(removeAt(rules, index))}
              >
                <Trash2 className="size-4" />
              </Button>
            </div>
          </details>
        );
      })}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={rules.length >= 30}
        onClick={() => set([...rules, newRule()])}
      >
        <Plus className="size-4" />
        {t("atlas.auto.add_rule")}
      </Button>
    </div>
  );
}
