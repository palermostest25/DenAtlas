import { randomUUID } from "node:crypto";

import type { CopyRef, Decision } from "@karakeep/shared/types/atlasDecisions";

import { setTagRule, tagRules } from "./atlas";
import {
  copiesOf,
  itemOf,
  joinItems,
  organisation,
  saveOrganisation,
} from "./atlasItems";
import type { Connection } from "./atlasItems";
import { separate, takeOut } from "./atlasProjects";

/** Every decision, in the order they have to be restored in. */
export function* exportDecisions(
  db: Connection,
  owner: string,
): Generator<string> {
  const line = (decision: Decision) => JSON.stringify(decision) + "\n";
  const REF = `SELECT r.requestId,e.url,e.title FROM atlasEvidence e
     JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner WHERE e.owner=?`;
  const byEntity = db.prepare(
    `${REF} AND e.entity=? ORDER BY e.evidenceId LIMIT 1`,
  );
  const byEvidence = db.prepare(`${REF} AND e.evidenceId=?`);
  const about = (entity: string) =>
    byEntity.get(owner, entity) as CopyRef | undefined;

  yield line({ decision: "settings", ...organisation(db, owner) });
  for (const rule of tagRules(db, owner))
    yield line({ decision: "tag", ...rule });

  const projects = db
    .prepare("SELECT id,lead FROM atlasProjects WHERE owner=? ORDER BY id")
    .all(owner) as { id: string; lead: number | null }[];
  for (const { id, lead } of projects) {
    const copies = copiesOf(db, owner, id).map(
      ({ evidenceId }) => byEvidence.get(owner, evidenceId) as CopyRef,
    );
    if (copies.length > 1)
      yield line({
        decision: "group",
        copies: copies.slice(0, 500),
        lead: lead
          ? ((byEvidence.get(owner, lead) as CopyRef | undefined) ?? null)
          : null,
      });
  }
  const pairs = db
    .prepare(
      "SELECT a,b FROM atlasMatches WHERE owner=? AND state='separate' ORDER BY id",
    )
    .all(owner) as { a: string; b: string }[];
  for (const pair of pairs) {
    const [a, b] = [about(pair.a), about(pair.b)];
    if (a && b) yield line({ decision: "separate", a, b });
  }
  const relations = db
    .prepare(
      `SELECT a,b,kind,why,state,seenAt FROM atlasRelations
       WHERE owner=? AND confirmed=1 ORDER BY id`,
    )
    .all(owner) as {
    a: string;
    b: string;
    kind: string;
    why: string;
    state: "current" | "rejected";
    seenAt: string;
  }[];
  for (const { a: left, b: right, ...rest } of relations) {
    const [a, b] = [about(left), about(right)];
    if (a && b) yield line({ decision: "relation", a, b, ...rest });
  }
  const said = db
    .prepare(
      `SELECT entity,evidenceId,requestId,kind,value,scope,versus,words,origin,revision,state,endedBy,createdAt
       FROM atlasStatements WHERE owner=? ORDER BY createdAt,rowid`,
    )
    .all(owner) as (Omit<
    Extract<Decision, { decision: "statement" }>,
    "decision" | "copy"
  > & { entity: string; evidenceId: number | null })[];
  for (const { entity, evidenceId, ...statement } of said) {
    const found =
      (evidenceId && (byEvidence.get(owner, evidenceId) as CopyRef)) ||
      about(entity);
    if (found) yield line({ decision: "statement", copy: found, ...statement });
  }
}

/** Makes one decision again. Repeating it changes nothing. */
export function restoreDecision(
  db: Connection,
  owner: string,
  decision: Decision,
) {
  const find = (ref: CopyRef) =>
    db
      .prepare(
        `SELECT e.evidenceId,e.entity FROM atlasEvidence e JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
         WHERE e.owner=? AND r.requestId=? AND e.url IS ? ORDER BY e.title=? DESC,e.evidenceId LIMIT 1`,
      )
      .get(owner, ref.requestId, ref.url, ref.title) as
      | { evidenceId: number; entity: string }
      | undefined;
  switch (decision.decision) {
    case "settings": {
      const { group, enrich } = decision;
      saveOrganisation(db, owner, { group, enrich });
      return true;
    }
    case "tag":
      setTagRule(db, owner, decision.tag, decision.becomes);
      return true;
    case "group": {
      const copies = decision.copies.flatMap((ref) => find(ref) ?? []);
      const items = new Set(
        copies.flatMap(({ entity }) => itemOf(db, owner, entity) ?? []),
      );
      if (copies.length < 2) return false;
      if (items.size > 1) {
        db.exec("BEGIN IMMEDIATE");
        try {
          joinItems(db, owner, [...items], {
            reason: "Restored from a backup",
            confirmed: true,
          });
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      }
      const lead = decision.lead && find(decision.lead);
      if (lead)
        db.prepare(
          `UPDATE atlasProjects SET lead=? WHERE owner=? AND id=(
             SELECT projectId FROM atlasMembers WHERE evidenceId=?)`,
        ).run(lead.evidenceId, owner, lead.evidenceId);
      return true;
    }
    case "separate": {
      const [a, b] = [find(decision.a), find(decision.b)];
      if (!a || !b || a.entity === b.entity) return false;
      // They can have been grouped by themselves while they were restored.
      if (itemOf(db, owner, a.entity) === itemOf(db, owner, b.entity))
        takeOut(db, owner, b.evidenceId);
      separate(db, owner, [a.entity], [b.entity]);
      return true;
    }
    case "relation": {
      const [a, b] = [find(decision.a), find(decision.b)];
      if (!a || !b || a.entity === b.entity) return false;
      db.prepare(
        `INSERT INTO atlasRelations(id,owner,a,b,kind,why,confirmed,state,seenAt) VALUES (?,?,?,?,?,?,1,?,?)
         ON CONFLICT(owner,a,b,kind) DO UPDATE SET confirmed=1,why=excluded.why,state=excluded.state`,
      ).run(
        randomUUID(),
        owner,
        a.entity,
        b.entity,
        decision.kind,
        decision.why,
        decision.state,
        decision.seenAt,
      );
      return true;
    }
    case "statement": {
      const found = find(decision.copy);
      if (!found) return false;
      db.prepare(
        `INSERT INTO atlasStatements(id,owner,requestId,target,entity,evidenceId,kind,value,scope,versus,words,origin,revision,state,endedBy,createdAt)
         VALUES (@id,@owner,@requestId,@entity,@entity,@evidenceId,@kind,@value,@scope,@versus,@words,@origin,@revision,@state,@endedBy,@createdAt)
         ON CONFLICT(owner,requestId,kind,scope) DO NOTHING`,
      ).run({
        id: randomUUID().replaceAll("-", ""),
        owner,
        ...found,
        requestId: decision.requestId,
        kind: decision.kind,
        value: decision.value,
        scope: decision.scope,
        versus: decision.versus,
        words: decision.words,
        origin: decision.origin,
        revision: decision.revision,
        state: decision.state,
        endedBy: decision.endedBy,
        createdAt: decision.createdAt,
      });
      return true;
    }
  }
}
