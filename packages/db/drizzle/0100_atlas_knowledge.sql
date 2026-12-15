CREATE TABLE atlasRecords (
  evidenceId INTEGER PRIMARY KEY NOT NULL REFERENCES atlasEvidence(evidenceId) ON DELETE CASCADE,
  owner TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'note',
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  keywords TEXT NOT NULL DEFAULT '',
  tagsJson TEXT NOT NULL DEFAULT '[]',
  tagsText TEXT NOT NULL DEFAULT '',
  factsJson TEXT NOT NULL DEFAULT '{}',
  factsText TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'raw',
  aiModel TEXT,
  updatedAt TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX atlas_records_owner_kind ON atlasRecords(owner, kind);
--> statement-breakpoint
CREATE INDEX atlas_records_owner_status ON atlasRecords(owner, status);
--> statement-breakpoint
CREATE TABLE atlasTags (
  evidenceId INTEGER NOT NULL REFERENCES atlasEvidence(evidenceId) ON DELETE CASCADE,
  owner TEXT NOT NULL,
  tag TEXT NOT NULL,
  PRIMARY KEY (evidenceId, tag)
);
--> statement-breakpoint
CREATE INDEX atlas_tags_owner_tag ON atlasTags(owner, tag);
--> statement-breakpoint
CREATE TABLE atlasFacts (
  evidenceId INTEGER NOT NULL REFERENCES atlasEvidence(evidenceId) ON DELETE CASCADE,
  owner TEXT NOT NULL,
  factKey TEXT NOT NULL,
  factValue TEXT NOT NULL,
  PRIMARY KEY (evidenceId, factKey)
);
--> statement-breakpoint
CREATE INDEX atlas_facts_owner_key ON atlasFacts(owner, factKey, factValue);
--> statement-breakpoint
DROP TRIGGER IF EXISTS atlas_insert;
--> statement-breakpoint
DROP TRIGGER IF EXISTS atlas_delete;
--> statement-breakpoint
DROP TABLE IF EXISTS atlasIndex;
--> statement-breakpoint
CREATE VIRTUAL TABLE atlasIndex USING fts5(tenant, title, summary, tags, keywords, facts, body, why, source, kind, tokenize='unicode61 remove_diacritics 2');
--> statement-breakpoint
CREATE TRIGGER atlas_insert AFTER INSERT ON atlasEvidence BEGIN
  INSERT INTO atlasIndex(rowid,tenant,title,summary,tags,keywords,facts,body,why,source,kind)
  SELECT new.rowid,hex(new.owner),new.title,'','','','',new.body,coalesce(r.why,''),r.source,CASE WHEN new.url IS NOT NULL THEN 'link' ELSE 'note' END
  FROM atlasReceipts r WHERE r.id=new.receipt AND r.owner=new.owner;
END;
--> statement-breakpoint
CREATE TRIGGER atlas_delete AFTER DELETE ON atlasEvidence BEGIN
  DELETE FROM atlasIndex WHERE rowid=old.rowid;
END;
--> statement-breakpoint
CREATE TRIGGER atlas_record_insert AFTER INSERT ON atlasRecords BEGIN
  DELETE FROM atlasIndex WHERE rowid=new.evidenceId;
  INSERT INTO atlasIndex(rowid,tenant,title,summary,tags,keywords,facts,body,why,source,kind)
  SELECT e.rowid,hex(e.owner),new.title,new.summary,new.tagsText,new.keywords,new.factsText,e.body,coalesce(r.why,''),r.source,new.kind
  FROM atlasEvidence e
  JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
  WHERE e.evidenceId=new.evidenceId AND e.owner=new.owner;
END;
--> statement-breakpoint
CREATE TRIGGER atlas_record_update AFTER UPDATE ON atlasRecords BEGIN
  DELETE FROM atlasIndex WHERE rowid=new.evidenceId;
  INSERT INTO atlasIndex(rowid,tenant,title,summary,tags,keywords,facts,body,why,source,kind)
  SELECT e.rowid,hex(e.owner),new.title,new.summary,new.tagsText,new.keywords,new.factsText,e.body,coalesce(r.why,''),r.source,new.kind
  FROM atlasEvidence e
  JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
  WHERE e.evidenceId=new.evidenceId AND e.owner=new.owner;
END;
--> statement-breakpoint
CREATE TRIGGER atlas_record_delete AFTER DELETE ON atlasRecords BEGIN
  DELETE FROM atlasIndex WHERE rowid=old.evidenceId;
  INSERT INTO atlasIndex(rowid,tenant,title,summary,tags,keywords,facts,body,why,source,kind)
  SELECT e.rowid,hex(e.owner),e.title,'','','','',e.body,coalesce(r.why,''),r.source,CASE WHEN e.url IS NOT NULL THEN 'link' ELSE 'note' END
  FROM atlasEvidence e
  JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
  WHERE e.evidenceId=old.evidenceId AND e.owner=old.owner;
END;
--> statement-breakpoint
INSERT INTO atlasIndex(rowid,tenant,title,summary,tags,keywords,facts,body,why,source,kind)
SELECT e.rowid,hex(e.owner),e.title,'','','','',e.body,coalesce(r.why,''),r.source,CASE WHEN e.url IS NOT NULL THEN 'link' ELSE 'note' END
FROM atlasEvidence e
JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner;
