-- The application validates the registry identity and version before each increment.
-- Store daily counters only. Use the server's UTC date.
CREATE TABLE IF NOT EXISTS market_daily_stats (
  day TEXT NOT NULL CHECK (date(day, '+0 days') IS day),
  id TEXT NOT NULL CHECK (length(id) > 0),
  version TEXT NOT NULL CHECK (length(version) > 0),
  downloads INTEGER NOT NULL DEFAULT 0 CHECK (downloads BETWEEN 0 AND 9007199254740991),
  installs INTEGER NOT NULL DEFAULT 0 CHECK (installs BETWEEN 0 AND 9007199254740991),
  updates INTEGER NOT NULL DEFAULT 0 CHECK (updates BETWEEN 0 AND 9007199254740991),
  PRIMARY KEY (day DESC, id, version)
) STRICT, WITHOUT ROWID;
