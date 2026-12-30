-- Several saved items that are the same project. Nothing is moved or deleted:
-- each copy only says which project it belongs to.
CREATE TABLE atlasProjects (
  id TEXT PRIMARY KEY NOT NULL,
  owner TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  -- The copy the owner picked to stand for the whole project.
  lead INTEGER,
  createdAt TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX atlas_projects_owner ON atlasProjects(owner);
--> statement-breakpoint
-- One row per saved copy: its project and what can be told from its text.
CREATE TABLE atlasMembers (
  evidenceId INTEGER PRIMARY KEY NOT NULL REFERENCES atlasEvidence(evidenceId) ON DELETE CASCADE,
  owner TEXT NOT NULL,
  projectId TEXT REFERENCES atlasProjects(id) ON DELETE SET NULL,
  reason TEXT,
  confirmed INTEGER NOT NULL DEFAULT 0,
  -- Saved before projects existed, so only the owner groups it.
  held INTEGER NOT NULL DEFAULT 0,
  -- The text changed since the columns below were worked out.
  stale INTEGER NOT NULL DEFAULT 1,
  role TEXT NOT NULL DEFAULT 'link',
  state TEXT,
  place TEXT,
  scope TEXT,
  stack TEXT,
  fit INTEGER NOT NULL DEFAULT 0,
  fitWhy TEXT,
  category TEXT,
  about TEXT NOT NULL DEFAULT ''
);
--> statement-breakpoint
CREATE INDEX atlas_members_project ON atlasMembers(projectId) WHERE projectId IS NOT NULL;
--> statement-breakpoint
CREATE INDEX atlas_members_stale ON atlasMembers(owner) WHERE stale=1;
--> statement-breakpoint
-- What identifies a copy for certain, such as gh:123 or link:example.com/app.
CREATE TABLE atlasKeys (
  evidenceId INTEGER NOT NULL REFERENCES atlasEvidence(evidenceId) ON DELETE CASCADE,
  owner TEXT NOT NULL,
  key TEXT NOT NULL,
  PRIMARY KEY (evidenceId, key)
);
--> statement-breakpoint
CREATE INDEX atlas_keys_owner ON atlasKeys(owner, key);
--> statement-breakpoint
-- Possible duplicates, and the pairs the owner wants kept apart.
CREATE TABLE atlasMatches (
  id TEXT PRIMARY KEY NOT NULL,
  owner TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  a TEXT NOT NULL,
  b TEXT NOT NULL,
  sure INTEGER NOT NULL,
  reason TEXT NOT NULL,
  detail TEXT,
  state TEXT NOT NULL DEFAULT 'open',
  updatedAt TEXT NOT NULL,
  UNIQUE(owner, a, b)
);
--> statement-breakpoint
CREATE INDEX atlas_matches_b ON atlasMatches(owner, b);
--> statement-breakpoint
CREATE TABLE atlasRelations (
  id TEXT PRIMARY KEY NOT NULL,
  owner TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  a TEXT NOT NULL,
  b TEXT NOT NULL,
  kind TEXT NOT NULL,
  why TEXT NOT NULL,
  confirmed INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'current',
  seenAt TEXT NOT NULL,
  UNIQUE(owner, a, b, kind)
);
--> statement-breakpoint
CREATE INDEX atlas_relations_b ON atlasRelations(owner, b);
--> statement-breakpoint
-- Every change to the grouping, so each can be undone.
CREATE TABLE atlasChanges (
  id TEXT PRIMARY KEY NOT NULL,
  owner TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  createdAt TEXT NOT NULL,
  undoneAt TEXT
);
--> statement-breakpoint
CREATE INDEX atlas_changes_owner ON atlasChanges(owner, createdAt);
--> statement-breakpoint
-- What the owner said about an item. It follows the copy it was said about.
CREATE TABLE atlasStatements (
  id TEXT PRIMARY KEY NOT NULL,
  owner TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  requestId TEXT NOT NULL,
  target TEXT NOT NULL,
  entity TEXT NOT NULL,
  evidenceId INTEGER,
  kind TEXT NOT NULL,
  value TEXT,
  scope TEXT NOT NULL DEFAULT '',
  versus TEXT,
  words TEXT NOT NULL DEFAULT '',
  origin TEXT NOT NULL,
  revision INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'current',
  endedBy TEXT,
  createdAt TEXT NOT NULL,
  UNIQUE(owner, requestId, kind, scope)
);
--> statement-breakpoint
CREATE INDEX atlas_statements_owner ON atlasStatements(owner, kind, state);
--> statement-breakpoint
CREATE INDEX atlas_statements_copy ON atlasStatements(evidenceId);
--> statement-breakpoint
CREATE INDEX atlas_statements_entity ON atlasStatements(owner, entity);
--> statement-breakpoint
CREATE TABLE atlasRepos (
  owner TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  repoId TEXT NOT NULL,
  name TEXT NOT NULL,
  meta TEXT NOT NULL DEFAULT '{}',
  readme TEXT NOT NULL DEFAULT '',
  images TEXT NOT NULL DEFAULT '[]',
  site TEXT,
  siteCheckedAt TEXT,
  etag TEXT,
  readmeEtag TEXT,
  state TEXT NOT NULL DEFAULT 'new',
  attempts INTEGER NOT NULL DEFAULT 0,
  checkAt TEXT NOT NULL,
  changedAt TEXT NOT NULL,
  PRIMARY KEY (owner, repoId)
);
--> statement-breakpoint
CREATE INDEX atlas_repos_due ON atlasRepos(owner, checkAt);
--> statement-breakpoint
-- A name can move from one repository to another, while the id never does.
CREATE TABLE atlasRepoNames (
  owner TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  repoId TEXT,
  checkAt TEXT NOT NULL,
  PRIMARY KEY (owner, name)
);
--> statement-breakpoint
CREATE INDEX atlas_repo_names_id ON atlasRepoNames(owner, repoId);
--> statement-breakpoint
-- When each connected service, or each host within one, was last read.
CREATE TABLE atlasSyncs (
  owner TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  label TEXT NOT NULL,
  firstOkAt TEXT,
  okAt TEXT,
  triedAt TEXT NOT NULL,
  problem TEXT,
  PRIMARY KEY (owner, scope)
);
--> statement-breakpoint
-- Questions with an exact answer, so a follow-up is about the same list.
CREATE TABLE atlasQueries (
  id TEXT PRIMARY KEY NOT NULL,
  owner TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  plan TEXT NOT NULL,
  items TEXT NOT NULL,
  createdAt TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX atlas_queries_owner ON atlasQueries(owner, createdAt);
--> statement-breakpoint
CREATE TABLE atlasOrganisation (
  owner TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  config TEXT NOT NULL DEFAULT '{}',
  scan TEXT NOT NULL DEFAULT '{}'
);
--> statement-breakpoint
CREATE TABLE atlasTagRules (
  owner TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  becomes TEXT,
  PRIMARY KEY (owner, tag)
);
--> statement-breakpoint
INSERT INTO atlasMembers(evidenceId,owner,held) SELECT evidenceId,owner,1 FROM atlasEvidence;
--> statement-breakpoint
-- What search looks through for one copy.
CREATE VIEW atlasDocs AS
  SELECT e.evidenceId docId,hex(e.owner) tenant,coalesce(rec.title,e.title) title,
    coalesce(rec.summary,'') summary,coalesce(rec.tagsText,'') tags,
    trim(coalesce(rec.keywords,'')||' '||coalesce(m.about,'')) keywords,
    coalesce(rec.factsText,'') facts,e.body,
    trim(coalesce(r.why,'')||' '||coalesce((
      SELECT group_concat(s.words,' ') FROM atlasStatements s
      WHERE s.evidenceId=e.evidenceId AND s.owner=e.owner AND s.state='current'),'')) why,
    r.source,coalesce(rec.kind,CASE WHEN e.url IS NOT NULL THEN 'link' ELSE 'note' END) kind
  FROM atlasEvidence e
  JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
  LEFT JOIN atlasRecords rec ON rec.evidenceId=e.evidenceId AND rec.owner=e.owner
  LEFT JOIN atlasMembers m ON m.evidenceId=e.evidenceId;
--> statement-breakpoint
DROP TRIGGER atlas_insert;
--> statement-breakpoint
DROP TRIGGER atlas_record_insert;
--> statement-breakpoint
DROP TRIGGER atlas_record_update;
--> statement-breakpoint
DROP TRIGGER atlas_record_delete;
--> statement-breakpoint
CREATE TRIGGER atlas_insert AFTER INSERT ON atlasEvidence BEGIN
  INSERT INTO atlasMembers(evidenceId,owner) VALUES (new.evidenceId,new.owner);
  UPDATE atlasStatements SET evidenceId=new.evidenceId
    WHERE owner=new.owner AND entity=new.entity AND evidenceId IS NULL;
  DELETE FROM atlasIndex WHERE rowid=new.evidenceId;
  INSERT INTO atlasIndex(rowid,tenant,title,summary,tags,keywords,facts,body,why,source,kind)
    SELECT * FROM atlasDocs WHERE docId=new.evidenceId;
END;
--> statement-breakpoint
CREATE TRIGGER atlas_update AFTER UPDATE OF entity,title,url,body ON atlasEvidence BEGIN
  UPDATE atlasMembers SET stale=1 WHERE evidenceId=new.evidenceId;
  UPDATE atlasStatements SET entity=new.entity WHERE evidenceId=new.evidenceId AND entity=old.entity;
  UPDATE OR IGNORE atlasMatches SET a=new.entity WHERE owner=new.owner AND a=old.entity AND old.entity!=new.entity
    AND NOT EXISTS (SELECT 1 FROM atlasEvidence e WHERE e.owner=new.owner AND e.entity=old.entity);
  UPDATE OR IGNORE atlasMatches SET b=new.entity WHERE owner=new.owner AND b=old.entity AND old.entity!=new.entity
    AND NOT EXISTS (SELECT 1 FROM atlasEvidence e WHERE e.owner=new.owner AND e.entity=old.entity);
  DELETE FROM atlasIndex WHERE rowid=new.evidenceId;
  INSERT INTO atlasIndex(rowid,tenant,title,summary,tags,keywords,facts,body,why,source,kind)
    SELECT * FROM atlasDocs WHERE docId=new.evidenceId;
END;
--> statement-breakpoint
-- Ids are used again, so nothing may keep pointing at one that is gone.
CREATE TRIGGER atlas_forget AFTER DELETE ON atlasEvidence BEGIN
  UPDATE atlasStatements SET evidenceId=(
      SELECT e.evidenceId FROM atlasEvidence e WHERE e.owner=old.owner AND e.entity=old.entity LIMIT 1)
    WHERE evidenceId=old.evidenceId;
  UPDATE atlasProjects SET lead=NULL WHERE owner=old.owner AND lead=old.evidenceId;
END;
--> statement-breakpoint
CREATE TRIGGER atlas_record_insert AFTER INSERT ON atlasRecords BEGIN
  UPDATE atlasMembers SET stale=1 WHERE evidenceId=new.evidenceId;
  DELETE FROM atlasIndex WHERE rowid=new.evidenceId;
  INSERT INTO atlasIndex(rowid,tenant,title,summary,tags,keywords,facts,body,why,source,kind)
    SELECT * FROM atlasDocs WHERE docId=new.evidenceId;
END;
--> statement-breakpoint
CREATE TRIGGER atlas_record_update AFTER UPDATE ON atlasRecords BEGIN
  UPDATE atlasMembers SET stale=1 WHERE evidenceId=new.evidenceId;
  DELETE FROM atlasIndex WHERE rowid=new.evidenceId;
  INSERT INTO atlasIndex(rowid,tenant,title,summary,tags,keywords,facts,body,why,source,kind)
    SELECT * FROM atlasDocs WHERE docId=new.evidenceId;
END;
--> statement-breakpoint
CREATE TRIGGER atlas_record_delete AFTER DELETE ON atlasRecords BEGIN
  DELETE FROM atlasIndex WHERE rowid=old.evidenceId;
  INSERT INTO atlasIndex(rowid,tenant,title,summary,tags,keywords,facts,body,why,source,kind)
    SELECT * FROM atlasDocs WHERE docId=old.evidenceId;
END;
--> statement-breakpoint
CREATE TRIGGER atlas_member_about AFTER UPDATE OF about ON atlasMembers WHEN new.about IS NOT old.about BEGIN
  DELETE FROM atlasIndex WHERE rowid=new.evidenceId;
  INSERT INTO atlasIndex(rowid,tenant,title,summary,tags,keywords,facts,body,why,source,kind)
    SELECT * FROM atlasDocs WHERE docId=new.evidenceId;
END;
--> statement-breakpoint
CREATE TRIGGER atlas_statement_insert AFTER INSERT ON atlasStatements WHEN new.evidenceId IS NOT NULL BEGIN
  DELETE FROM atlasIndex WHERE rowid=new.evidenceId;
  INSERT INTO atlasIndex(rowid,tenant,title,summary,tags,keywords,facts,body,why,source,kind)
    SELECT * FROM atlasDocs WHERE docId=new.evidenceId;
END;
--> statement-breakpoint
CREATE TRIGGER atlas_statement_update AFTER UPDATE OF evidenceId,words,state ON atlasStatements BEGIN
  DELETE FROM atlasIndex WHERE rowid IN (old.evidenceId,new.evidenceId);
  INSERT INTO atlasIndex(rowid,tenant,title,summary,tags,keywords,facts,body,why,source,kind)
    SELECT * FROM atlasDocs WHERE docId IN (old.evidenceId,new.evidenceId);
END;
--> statement-breakpoint
CREATE TRIGGER atlas_statement_delete AFTER DELETE ON atlasStatements WHEN old.evidenceId IS NOT NULL BEGIN
  DELETE FROM atlasIndex WHERE rowid=old.evidenceId;
  INSERT INTO atlasIndex(rowid,tenant,title,summary,tags,keywords,facts,body,why,source,kind)
    SELECT * FROM atlasDocs WHERE docId=old.evidenceId;
END;
