-- Search projection tables for runtime/knowledge (Collaborator B).
-- Prefix: search_. Executed inside openStore initialization transaction.

CREATE TABLE search_docs (
  node TEXT PRIMARY KEY,
  version INTEGER NOT NULL CHECK(version > 0),
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  token_count INTEGER NOT NULL CHECK(token_count >= 0),
  seq INTEGER NOT NULL CHECK(seq > 0)
) STRICT;

CREATE TABLE search_terms (
  term TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('word','gram')),
  node TEXT NOT NULL REFERENCES search_docs(node) ON DELETE CASCADE,
  tf INTEGER NOT NULL CHECK(tf > 0),
  first_pos INTEGER NOT NULL CHECK(first_pos >= 0),
  PRIMARY KEY(term, kind, node)
) STRICT;

CREATE INDEX search_terms_lookup ON search_terms(term, kind, node);
CREATE INDEX search_terms_node ON search_terms(node);
