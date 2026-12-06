PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
INSERT OR IGNORE INTO meta VALUES ('revision', 0);
CREATE TABLE IF NOT EXISTS libraries (
  source TEXT, library TEXT, id TEXT UNIQUE, title TEXT NOT NULL, epoch TEXT, ack INTEGER DEFAULT 0,
  last_success TEXT, last_seen TEXT, phase TEXT DEFAULT '待对账', pending INTEGER DEFAULT 0, PRIMARY KEY (source, library)
);
CREATE TABLE IF NOT EXISTS objects (
  id TEXT PRIMARY KEY, source TEXT NOT NULL, library TEXT NOT NULL, key TEXT NOT NULL, kind TEXT NOT NULL,
  parent TEXT, state TEXT NOT NULL, title TEXT NOT NULL, year INTEGER, date_added TEXT, data TEXT NOT NULL,
  UNIQUE (source, library, key), FOREIGN KEY (source,library) REFERENCES libraries(source,library)
);
CREATE INDEX IF NOT EXISTS objects_parent ON objects (parent, state, kind);
CREATE INDEX IF NOT EXISTS objects_kind ON objects (kind, state, title, id);
CREATE INDEX IF NOT EXISTS objects_library ON objects (source, library, kind, state);
CREATE TABLE IF NOT EXISTS membership (
  collection TEXT NOT NULL, object TEXT NOT NULL REFERENCES objects(id), PRIMARY KEY (collection, object)
);
CREATE INDEX IF NOT EXISTS membership_object ON membership (object);
CREATE TABLE IF NOT EXISTS local (
  id TEXT PRIMARY KEY REFERENCES objects(id), revision INTEGER NOT NULL DEFAULT 0,
  rating INTEGER NOT NULL DEFAULT 0 CHECK (rating BETWEEN 0 AND 3), fields TEXT NOT NULL DEFAULT '{}', role TEXT
);
CREATE INDEX IF NOT EXISTS local_rating ON local (rating);
CREATE TABLE IF NOT EXISTS defs (
  id TEXT PRIMARY KEY, family TEXT NOT NULL, name TEXT NOT NULL, type TEXT NOT NULL,
  config TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS note_memberships (
  note TEXT NOT NULL REFERENCES objects(id), category TEXT NOT NULL REFERENCES defs(id),
  origin TEXT NOT NULL CHECK (origin IN ('manual','rule')), PRIMARY KEY (note, category, origin)
);
CREATE INDEX IF NOT EXISTS note_memberships_category ON note_memberships (category, note);
CREATE TABLE IF NOT EXISTS note_render (
  id TEXT PRIMARY KEY REFERENCES objects(id), parsed TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS note_links (
  note TEXT NOT NULL REFERENCES objects(id), idx INTEGER NOT NULL, target TEXT NOT NULL,
  annotation TEXT, data TEXT NOT NULL, PRIMARY KEY (note,idx)
);
CREATE INDEX IF NOT EXISTS note_links_target ON note_links (target, note);
CREATE TABLE IF NOT EXISTS merge_log (
  original TEXT PRIMARY KEY REFERENCES objects(id), target TEXT NOT NULL, conflicts TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assets (
  id TEXT PRIMARY KEY, mime TEXT NOT NULL, name TEXT NOT NULL, width INTEGER, height INTEGER,
  bytes INTEGER NOT NULL, ocr TEXT, status TEXT NOT NULL DEFAULT 'pending'
);
CREATE TABLE IF NOT EXISTS asset_refs (
  asset TEXT NOT NULL, owner TEXT NOT NULL REFERENCES objects(id), PRIMARY KEY (asset,owner)
);
CREATE INDEX IF NOT EXISTS asset_refs_owner ON asset_refs (owner);
CREATE TABLE IF NOT EXISTS segments (
  rowid INTEGER PRIMARY KEY, doc TEXT NOT NULL REFERENCES objects(id), owner TEXT NOT NULL REFERENCES objects(id),
  field TEXT NOT NULL, text TEXT NOT NULL, folded TEXT NOT NULL, location TEXT
);
CREATE INDEX IF NOT EXISTS segment_doc ON segments(doc);
CREATE VIRTUAL TABLE IF NOT EXISTS segments_fts USING fts5(folded, content='segments', content_rowid='rowid', tokenize='trigram case_sensitive 1');
CREATE TRIGGER IF NOT EXISTS segment_insert AFTER INSERT ON segments BEGIN
  INSERT INTO segments_fts(rowid, folded) VALUES(new.rowid, new.folded);
END;
CREATE TRIGGER IF NOT EXISTS segment_delete AFTER DELETE ON segments BEGIN
  INSERT INTO segments_fts(segments_fts,rowid,folded) VALUES('delete',old.rowid,old.folded);
END;
CREATE TABLE IF NOT EXISTS snapshots (
  token TEXT PRIMARY KEY, source TEXT NOT NULL, library TEXT NOT NULL, epoch TEXT NOT NULL,
  part INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS staged (
  token TEXT NOT NULL REFERENCES snapshots(token) ON DELETE CASCADE,
  key TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (token,key)
);
PRAGMA user_version = 1;
