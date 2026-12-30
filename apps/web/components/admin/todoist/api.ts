import type { Plan } from "@/server/atlasResolve";
import type {
  Decision,
  importStatus,
  previewImport,
} from "@/server/atlasTodoistImport";
import type { listRepairs } from "@/server/atlasTodoistRepair";
import type { ImportConfig } from "@/server/atlasTodoistRules";

export type Status = Awaited<ReturnType<typeof importStatus>>;
export type Preview = Awaited<ReturnType<typeof previewImport>>;
export type Repairs = ReturnType<typeof listRepairs>;
export type RepairItem = Repairs["items"][number];

export type Request =
  | { action: "preview" | "disable" | "sync" | "repairs" }
  | { action: "config"; config: ImportConfig }
  | { action: "enable"; existing: "include" | "future" }
  | {
      action: "example";
      title: string;
      description: string;
      comments: string[];
    }
  | { action: "save"; taskId: string; decision: Decision }
  | { action: "retry" | "skip"; taskId: string }
  | { action: "plan"; evidenceId: number }
  | {
      action: "repair";
      repair: { evidenceId: number; resources: Decision["resources"] };
    }
  | { action: "undo"; id: string };

export const STATUS_KEY = ["atlas-todoist-import"];

export class RequestError extends Error {
  status: number;
  constructor(status: number) {
    super("Todoist import failed");
    this.status = status;
  }
}

export async function request<T = unknown>(body?: Request): Promise<T> {
  const response = await fetch(
    "/api/atlas/todoist/import",
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : { cache: "no-store" },
  );
  if (!response.ok) throw new RequestError(response.status);
  return response.json();
}

export type { Plan };

export function replaceAt<T>(list: T[], index: number, item: T) {
  return list.map((old, i) => (i === index ? item : old));
}

export function removeAt<T>(list: T[], index: number) {
  return list.filter((_, i) => i !== index);
}
