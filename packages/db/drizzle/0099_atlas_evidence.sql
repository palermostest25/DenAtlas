CREATE TABLE atlasReceipts (
  id TEXT PRIMARY KEY NOT NULL,
  owner TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  requestId TEXT NOT NULL,
  raw TEXT NOT NULL,
  why TEXT,
  source TEXT NOT NULL,
  externalId TEXT,
  account TEXT,
  tasks TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  UNIQUE(owner,requestId), UNIQUE(owner,id)
);
--> statement-breakpoint
CREATE TABLE atlasEvidence (
  evidenceId INTEGER PRIMARY KEY,
  owner TEXT NOT NULL,
  receipt TEXT NOT NULL,
  entity TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT,
  body TEXT NOT NULL,
  FOREIGN KEY(owner,receipt) REFERENCES atlasReceipts(owner,id) ON DELETE CASCADE,
  UNIQUE(owner,receipt,entity)
);
--> statement-breakpoint
CREATE INDEX atlas_entity ON atlasEvidence(owner,entity);
--> statement-breakpoint
CREATE INDEX atlas_recent ON atlasReceipts(owner,createdAt DESC);
--> statement-breakpoint
CREATE VIRTUAL TABLE atlasIndex USING fts5(tenant, title, body, why, source, tokenize='unicode61 remove_diacritics 2');
--> statement-breakpoint
CREATE TRIGGER atlas_insert AFTER INSERT ON atlasEvidence BEGIN
  INSERT INTO atlasIndex(rowid,tenant,title,body,why,source)
  SELECT new.rowid,hex(new.owner),new.title,new.body,why,source FROM atlasReceipts WHERE id=new.receipt;
END;
--> statement-breakpoint
CREATE TRIGGER atlas_delete AFTER DELETE ON atlasEvidence BEGIN
  DELETE FROM atlasIndex WHERE rowid=old.rowid;
END;
