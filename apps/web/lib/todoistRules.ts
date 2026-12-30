import type {
  TodoLabel,
  TodoProject,
  TodoSection,
} from "@/server/atlasTodoist";
import type { Rule } from "@/server/atlasTodoistRules";

/** The names behind the ids, for checking that a rule still makes sense. */
export interface TodoistMap {
  projects: TodoProject[];
  sections: TodoSection[];
  labels: TodoLabel[];
}

export type RuleProblem =
  | "empty"
  | "whole_project"
  | "project_gone"
  | "section_gone"
  | "label_gone";

/** Shared and team projects are never imported from. */
export function personal(project: TodoProject) {
  return !project.is_shared && !project.workspace_id && !project.is_archived;
}

/** Why a rule can't be used. A broken rule matches nothing at all. */
export function ruleProblem(rule: Rule, map: TodoistMap): RuleProblem | null {
  const project = map.projects.find(({ id }) => id === rule.projectId);
  if (rule.projectId && !(project && personal(project))) return "project_gone";
  if (rule.sectionId) {
    const section = map.sections.find(({ id }) => id === rule.sectionId);
    if (
      !section ||
      section.is_archived ||
      (rule.projectId && section.project_id !== rule.projectId)
    )
      return "section_gone";
  }
  if (rule.labelId && !map.labels.some(({ id }) => id === rule.labelId))
    return "label_gone";
  const narrow =
    rule.sectionId || rule.labelId || rule.priority || rule.words.length;
  if (rule.projectId && !rule.sectionId && !rule.wholeProject)
    // With "any", the project alone would be enough.
    return narrow && rule.match === "all" ? null : "whole_project";
  return narrow || rule.projectId ? null : "empty";
}
