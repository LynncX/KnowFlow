CREATE TABLE library (
  learner TEXT PRIMARY KEY
) STRICT;

CREATE TABLE objects (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('document','section','block','concept','anchor','snapshot','event')),
  created INTEGER NOT NULL
) STRICT;

-- Only document, section, block and concept objects have editable content.
CREATE TABLE nodes (
  id TEXT PRIMARY KEY REFERENCES objects,
  parent TEXT REFERENCES nodes,
  position INTEGER NOT NULL CHECK(position >= 0),
  head INTEGER NOT NULL,
  UNIQUE(parent,position),
  FOREIGN KEY(id,head) REFERENCES revisions(node,version) DEFERRABLE INITIALLY DEFERRED
) STRICT;
CREATE TABLE revisions (
  node TEXT NOT NULL REFERENCES nodes,
  version INTEGER NOT NULL CHECK(version > 0),
  body TEXT NOT NULL CHECK(json_valid(body)),
  author TEXT NOT NULL,
  created INTEGER NOT NULL,
  PRIMARY KEY(node,version)
) STRICT;

CREATE TABLE anchors (
  id TEXT PRIMARY KEY REFERENCES objects,
  node TEXT NOT NULL,
  version INTEGER NOT NULL,
  selector TEXT NOT NULL CHECK(json_valid(selector)),
  FOREIGN KEY(node,version) REFERENCES revisions(node,version)
) STRICT;
CREATE INDEX anchors_location ON anchors(node,version);

CREATE TABLE relations (
  source TEXT NOT NULL REFERENCES nodes,
  predicate TEXT NOT NULL,
  target TEXT NOT NULL REFERENCES nodes,
  evidence TEXT NOT NULL REFERENCES objects,
  PRIMARY KEY(source,predicate,target,evidence)
) STRICT;
CREATE INDEX inbound ON relations(target,predicate);

CREATE TABLE snapshots (
  id TEXT PRIMARY KEY REFERENCES objects,
  workspace TEXT NOT NULL,
  state TEXT NOT NULL CHECK(json_valid(state))
) STRICT;
CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT UNIQUE NOT NULL REFERENCES objects,
  type TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  actor TEXT NOT NULL,
  device TEXT NOT NULL,
  session TEXT NOT NULL,
  occurred INTEGER NOT NULL,
  snapshot TEXT REFERENCES snapshots,
  payload TEXT NOT NULL CHECK(json_valid(payload))
) STRICT;
CREATE INDEX timeline ON events(session,occurred);
CREATE INDEX by_type ON events(type,seq);
CREATE TABLE event_targets (
  event TEXT NOT NULL REFERENCES events(id),
  target TEXT NOT NULL REFERENCES objects,
  version INTEGER,
  PRIMARY KEY(event,target),
  FOREIGN KEY(target,version) REFERENCES revisions(node,version)
) STRICT;
CREATE INDEX by_target ON event_targets(target,event);

CREATE TABLE receipts (
  key TEXT PRIMARY KEY,
  digest TEXT NOT NULL,
  result TEXT NOT NULL CHECK(json_valid(result))
) STRICT;
CREATE TABLE checkpoints (
  consumer TEXT PRIMARY KEY,
  seq INTEGER NOT NULL
) STRICT;

CREATE TABLE exposures (
  node TEXT NOT NULL,
  version INTEGER NOT NULL,
  event TEXT NOT NULL REFERENCES events(id),
  PRIMARY KEY(node,version,event),
  FOREIGN KEY(node,version) REFERENCES revisions(node,version)
) STRICT;
CREATE TABLE extensions (name TEXT PRIMARY KEY, digest TEXT NOT NULL) STRICT;
