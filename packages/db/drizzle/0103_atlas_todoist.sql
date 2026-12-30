-- Auto-import from Todoist: one row of settings and health per owner.
CREATE TABLE atlasTodoist (
  owner TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  config TEXT NOT NULL,
  syncToken TEXT,
  checkedAt TEXT,
  okAt TEXT,
  error TEXT,
  lease TEXT,
  leaseUntil INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
-- How far each matching task has come, so a restart never repeats a step.
CREATE TABLE atlasTodoistTasks (
  owner TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  account TEXT NOT NULL,
  taskId TEXT NOT NULL,
  status TEXT NOT NULL,
  reason TEXT,
  ruleId TEXT,
  fingerprint TEXT NOT NULL DEFAULT '',
  settleAt INTEGER NOT NULL DEFAULT 0,
  retryAt INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL,
  plan TEXT,
  decision TEXT,
  saved TEXT NOT NULL DEFAULT '[]',
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL,
  PRIMARY KEY (owner, account, taskId)
);
--> statement-breakpoint
CREATE INDEX atlas_todoist_tasks_recent ON atlasTodoistTasks(owner, status, updatedAt);
--> statement-breakpoint
-- What each repair of an earlier import changed, so it can be undone.
CREATE TABLE atlasTodoistRepairs (
  id TEXT PRIMARY KEY NOT NULL,
  owner TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  evidenceId INTEGER NOT NULL,
  before TEXT NOT NULL,
  after TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  undoneAt TEXT
);
--> statement-breakpoint
CREATE INDEX atlas_todoist_repairs_owner ON atlasTodoistRepairs(owner, createdAt);
