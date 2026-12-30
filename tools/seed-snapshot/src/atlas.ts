import path from "path";
import Database from "better-sqlite3";

import {
  LARGE,
  seedExamples,
  seedHomelab,
  SMALL,
} from "@karakeep/db/atlasFixtures";

// Adds a made-up homelab to a dev database: 12 projects, or 250 with --large.
const args = process.argv.slice(2);
const email = args.find((arg) => arg.includes("@")) ?? "test1@example.com";
if (!email.endsWith("@example.com"))
  throw new Error("Only a seed user can get made-up data.");
const dataDir =
  process.env.DATA_DIR ?? path.resolve(import.meta.dirname, "../../../data");
const db = new Database(path.join(dataDir, "db.db"), { fileMustExist: true });
db.pragma("foreign_keys = ON");
const user = db.prepare("SELECT id FROM user WHERE email=?").get(email) as
  | { id: string }
  | undefined;
if (!user) throw new Error(`There's no ${email} in ${dataDir}.`);
db.prepare(
  "DELETE FROM atlasReceipts WHERE owner=? AND source IN ('github:primary','arcane:primary','todoist:primary','Demo import')",
).run(user.id);
seedHomelab(db, user.id, args.includes("--large") ? LARGE : SMALL);
if (args.includes("--examples")) seedExamples(db, user.id);
db.close();
console.log(`Added a made-up homelab for ${email}.`);
