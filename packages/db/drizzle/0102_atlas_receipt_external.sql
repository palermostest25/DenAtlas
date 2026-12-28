-- Matching bookmarks to their captures scanned every capture per bookmark.
CREATE INDEX atlas_receipt_external ON atlasReceipts(owner,externalId);
