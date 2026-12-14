import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";

type Store = Pick<Database.Database, "prepare" | "exec">;
export interface Citation {
  id: string;
  title: string;
  text: string;
  source: string;
  createdAt: string;
  url: string | null;
  why: string | null;
}
export interface Turn {
  question: string;
  citations: Citation[];
  answer: string | null;
  model: string | null;
}

export function conversation(db: Store, owner: string) {
  const rows = db
    .prepare(`SELECT message.content FROM chatSessions session JOIN chatMessages message ON message.chatId=session.id
    WHERE session.userId=? AND session.id=? AND message.role='assistant'
    ORDER BY message.createdAt DESC, message.rowid DESC LIMIT 20`)
    .all(owner, "atlas:" + owner) as { content: string }[];
  return rows.reverse().map((row) => JSON.parse(row.content) as Turn);
}

export function clearConversation(db: Store, owner: string) {
  db.prepare("DELETE FROM chatSessions WHERE userId=? AND id=?").run(
    owner,
    "atlas:" + owner,
  );
}

export function rememberTurn(db: Store, owner: string, turn: Turn) {
  const now = Date.now();
  const session = "atlas:" + owner;
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      "INSERT INTO chatSessions(id,userId,title,createdAt,modifiedAt) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET modifiedAt=excluded.modifiedAt WHERE chatSessions.userId=excluded.userId",
    ).run(session, owner, "DenAtlas", now, now);
    const insert = db.prepare(
      "INSERT INTO chatMessages(id,chatId,role,content,createdAt) SELECT ?,id,?,?,? FROM chatSessions WHERE id=? AND userId=?",
    );
    insert.run(randomUUID(), "user", turn.question, now, session, owner);
    insert.run(
      randomUUID(),
      "assistant",
      JSON.stringify(turn),
      now,
      session,
      owner,
    );
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
