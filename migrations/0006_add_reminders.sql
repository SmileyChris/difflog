-- One row per installed app that asked for reminders. Holds no interests or diffs.

CREATE TABLE reminders (
  endpoint TEXT PRIMARY KEY,        -- Push address, which only this device and its browser vendor know
  p256dh TEXT NOT NULL,             -- The device's public key, for encrypting messages to it
  auth TEXT NOT NULL,
  profile_id TEXT REFERENCES profiles(id) ON DELETE SET NULL, -- Only for synced profiles
  last_diff_at INTEGER,             -- Unix milliseconds, as are the times below
  utc_offset INTEGER NOT NULL DEFAULT 0, -- Minutes ahead of UTC, to stay quiet at night
  kind TEXT,                        -- The next reminder: day1, day2 or last
  due_at INTEGER,                   -- When to send it, or null after the last one
  updated_at INTEGER NOT NULL
);

CREATE INDEX idx_reminders_due ON reminders(due_at);
CREATE INDEX idx_reminders_profile ON reminders(profile_id);
