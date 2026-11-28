-- 手機記下、尚未寫進 GnuCash 的條目
CREATE TABLE entries (
  id          TEXT PRIMARY KEY,
  status      TEXT NOT NULL DEFAULT 'pending',   -- pending | syncing | synced | rejected
  date        TEXT NOT NULL,
  description TEXT NOT NULL,
  note        TEXT NOT NULL DEFAULT '',
  pay_account TEXT NOT NULL,
  splits      TEXT NOT NULL,                     -- JSON: [{account, amount, memo}]
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  synced_at   TEXT,
  tx_guid     TEXT,
  error       TEXT
);
CREATE INDEX entries_status ON entries(status);

-- 查詢用快照，每年一塊 JSON，由桌機上傳
CREATE TABLE chunks (
  key        TEXT PRIMARY KEY,
  hash       TEXT NOT NULL,
  body       TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- meta（科目清單）與 status（最近一次同步結果）
CREATE TABLE kv (
  key        TEXT PRIMARY KEY,
  hash       TEXT NOT NULL DEFAULT '',
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
