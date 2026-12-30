-- Takes 0105_atlas_projects out again. Everything saved stays; groupings and
-- opinions go. Only needed to clean up: older versions ignore these tables.
DROP TRIGGER atlas_insert;
DROP TRIGGER atlas_update;
DROP TRIGGER atlas_forget;
DROP TRIGGER atlas_record_insert;
DROP TRIGGER atlas_record_update;
DROP TRIGGER atlas_record_delete;
DROP TRIGGER atlas_member_about;
DROP TRIGGER atlas_statement_insert;
DROP TRIGGER atlas_statement_update;
DROP TRIGGER atlas_statement_delete;
DROP VIEW atlasDocs;
DROP TABLE atlasKeys;
DROP TABLE atlasMembers;
DROP TABLE atlasProjects;
DROP TABLE atlasMatches;
DROP TABLE atlasRelations;
DROP TABLE atlasChanges;
DROP TABLE atlasStatements;
DROP TABLE atlasRepos;
DROP TABLE atlasRepoNames;
DROP TABLE atlasSyncs;
DROP TABLE atlasQueries;
DROP TABLE atlasOrganisation;
DROP TABLE atlasTagRules;
DELETE FROM atlasIndex;
INSERT INTO atlasIndex(rowid,tenant,title,summary,tags,keywords,facts,body,why,source,kind)
  SELECT e.rowid,hex(e.owner),coalesce(rec.title,e.title),coalesce(rec.summary,''),coalesce(rec.tagsText,''),
    coalesce(rec.keywords,''),coalesce(rec.factsText,''),e.body,coalesce(r.why,''),r.source,
    coalesce(rec.kind,CASE WHEN e.url IS NOT NULL THEN 'link' ELSE 'note' END)
  FROM atlasEvidence e JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
  LEFT JOIN atlasRecords rec ON rec.evidenceId=e.evidenceId AND rec.owner=e.owner;
CREATE TRIGGER atlas_insert AFTER INSERT ON atlasEvidence BEGIN
  INSERT INTO atlasIndex(rowid,tenant,title,summary,tags,keywords,facts,body,why,source,kind)
  SELECT new.rowid,hex(new.owner),new.title,'','','','',new.body,coalesce(r.why,''),r.source,CASE WHEN new.url IS NOT NULL THEN 'link' ELSE 'note' END
  FROM atlasReceipts r WHERE r.id=new.receipt AND r.owner=new.owner;
END;
CREATE TRIGGER atlas_record_insert AFTER INSERT ON atlasRecords BEGIN
  DELETE FROM atlasIndex WHERE rowid=new.evidenceId;
  INSERT INTO atlasIndex(rowid,tenant,title,summary,tags,keywords,facts,body,why,source,kind)
  SELECT e.rowid,hex(e.owner),new.title,new.summary,new.tagsText,new.keywords,new.factsText,e.body,coalesce(r.why,''),r.source,new.kind
  FROM atlasEvidence e
  JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
  WHERE e.evidenceId=new.evidenceId AND e.owner=new.owner;
END;
CREATE TRIGGER atlas_record_update AFTER UPDATE ON atlasRecords BEGIN
  DELETE FROM atlasIndex WHERE rowid=new.evidenceId;
  INSERT INTO atlasIndex(rowid,tenant,title,summary,tags,keywords,facts,body,why,source,kind)
  SELECT e.rowid,hex(e.owner),new.title,new.summary,new.tagsText,new.keywords,new.factsText,e.body,coalesce(r.why,''),r.source,new.kind
  FROM atlasEvidence e
  JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
  WHERE e.evidenceId=new.evidenceId AND e.owner=new.owner;
END;
CREATE TRIGGER atlas_record_delete AFTER DELETE ON atlasRecords BEGIN
  DELETE FROM atlasIndex WHERE rowid=old.evidenceId;
  INSERT INTO atlasIndex(rowid,tenant,title,summary,tags,keywords,facts,body,why,source,kind)
  SELECT e.rowid,hex(e.owner),e.title,'','','','',e.body,coalesce(r.why,''),r.source,CASE WHEN e.url IS NOT NULL THEN 'link' ELSE 'note' END
  FROM atlasEvidence e
  JOIN atlasReceipts r ON r.id=e.receipt AND r.owner=e.owner
  WHERE e.evidenceId=old.evidenceId AND e.owner=old.owner;
END;
