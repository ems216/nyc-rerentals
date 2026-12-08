-- People who asked for alerts. One row per address.
CREATE TABLE IF NOT EXISTS subscribers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  -- pending: signed up, not confirmed yet; active: gets alerts; unsubscribed
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'unsubscribed')),
  -- secret in the confirm and unsubscribe links
  token TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  confirm_sent_at TEXT,
  confirmed_at TEXT,
  unsubscribed_at TEXT
);
CREATE INDEX IF NOT EXISTS subscribers_active ON subscribers (status, id);

-- One row per hourly alert, so a retried send never emails anyone twice.
CREATE TABLE IF NOT EXISTS sends (
  batch_id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  listings INTEGER NOT NULL,
  -- highest subscriber id already emailed
  cursor INTEGER NOT NULL DEFAULT 0,
  sent INTEGER NOT NULL DEFAULT 0,
  done_at TEXT
);
