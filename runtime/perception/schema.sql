-- Learning activity evidence projection for runtime/perception (Collaborator A).
-- Prefix: act_. Executed inside openStore initialization transaction.

CREATE TABLE act_evidence (
  event TEXT PRIMARY KEY,
  seq INTEGER NOT NULL UNIQUE CHECK(seq > 0),
  node TEXT NOT NULL,
  version INTEGER NOT NULL CHECK(version > 0),
  type TEXT NOT NULL CHECK(type IN ('branch.opened','hint.requested','attempt.submitted')),
  category TEXT NOT NULL CHECK(category IN ('contact','hint','assisted_attempt','independent_attempt')),
  workspace TEXT NOT NULL,
  actor TEXT NOT NULL,
  device TEXT NOT NULL,
  session TEXT NOT NULL,
  occurred INTEGER NOT NULL CHECK(occurred >= 0),
  payload TEXT NOT NULL CHECK(json_valid(payload))
) STRICT;

CREATE INDEX act_evidence_node ON act_evidence(node, version, occurred, seq);
CREATE INDEX act_evidence_session ON act_evidence(session, occurred, seq);
