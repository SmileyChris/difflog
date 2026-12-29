-- Star and TLDR ids are "diffId:pIndex", which anyone can work out for a public
-- diff. Key them by profile as well, so one profile's rows can't take another's ids.

CREATE TABLE stars_new (
  id TEXT NOT NULL,                 -- "diffId:pIndex"
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  encrypted_data TEXT NOT NULL,     -- base64(AES-GCM encrypted JSON)
  created_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (profile_id, id)
);
INSERT INTO stars_new (id, profile_id, encrypted_data, created_at)
  SELECT id, profile_id, encrypted_data, created_at FROM stars;
DROP TABLE stars;
ALTER TABLE stars_new RENAME TO stars;

CREATE TABLE tldrs_new (
  id TEXT NOT NULL,                 -- "diffId:pIndex"
  profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  encrypted_data TEXT NOT NULL,     -- base64(AES-GCM encrypted JSON of TldrEntry)
  created_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (profile_id, id)
);
INSERT INTO tldrs_new (id, profile_id, encrypted_data, created_at)
  SELECT id, profile_id, encrypted_data, created_at FROM tldrs;
DROP TABLE tldrs;
ALTER TABLE tldrs_new RENAME TO tldrs;
