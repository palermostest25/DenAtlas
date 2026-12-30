import type { Connection, Copy } from "./atlasItems";

const ORDER = ["repo", "site", "link", "part", "note", "app", "container"];

/** The copy that stands for an item: the owner's choice, or what says most. */
export function leadOf(db: Connection, owner: string, copies: Copy[]) {
  const project = copies.find((copy) => copy.projectId)?.projectId;
  const chosen = db
    .prepare("SELECT lead FROM atlasProjects WHERE id=? AND owner=?")
    .get(project ?? null, owner) as { lead: number | null } | undefined;
  return leadAmong(copies, chosen?.lead);
}

export function leadAmong<
  T extends Pick<Copy, "evidenceId" | "role" | "status">,
>(copies: T[], chosen?: number | null): T {
  const place = (copy: T) => {
    const index = ORDER.indexOf(copy.role);
    return index < 0 ? ORDER.length : index;
  };
  const written = (copy: T) =>
    ["edited", "indexed"].indexOf(copy.status ?? "") + 1 || 3;
  const edited = (copy: T) =>
    Number(copy.status !== "edited" || place(copy) > 4);
  return [...copies].sort(
    (a, b) =>
      Number(b.evidenceId === chosen) - Number(a.evidenceId === chosen) ||
      edited(a) - edited(b) ||
      place(a) - place(b) ||
      written(a) - written(b) ||
      b.evidenceId - a.evidenceId,
  )[0];
}
