-- 會員網站的初始結構。每次連線都要開啟外鍵，時間一律用 Unix 秒。
-- 服務負責登入、群內權限、推廣資格、選人、保留輪次與重送時的內容比對。
-- 在 BEGIN IMMEDIATE 交易內重讀隊列、決定規則並寫入結果，完成後 COMMIT。
-- 交付與核對會觸發記帳，服務不應再寫入點數或覆寫歷史資料。
PRAGMA foreign_keys = ON;

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  bot INTEGER NOT NULL DEFAULT 0 CHECK (bot IN (0,1)),
  display_name TEXT NOT NULL CHECK (length(trim(display_name)) > 0)
) STRICT;
CREATE TABLE credentials (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL
) STRICT;
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES credentials(user_id),
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX sessions_by_expiry ON sessions(expires_at);
CREATE TABLE groups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  demo INTEGER NOT NULL DEFAULT 0 CHECK (demo IN (0,1)),
  mode TEXT NOT NULL DEFAULT 'rotate' CHECK (mode IN ('rotate','points'))
) STRICT;
CREATE TABLE members (
  group_id TEXT NOT NULL REFERENCES groups(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner','member')),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  joined INTEGER NOT NULL DEFAULT 1 CHECK (joined IN (0,1)),
  turn INTEGER NOT NULL CHECK (turn >= 0),
  points INTEGER NOT NULL DEFAULT 0 CHECK (points <= 3),
  PRIMARY KEY (group_id,user_id),
  UNIQUE (group_id,turn)
) STRICT;
CREATE UNIQUE INDEX one_owner ON members(group_id) WHERE role = 'owner';

-- 僅儲存邀請碼的雜湊。建立者權限由服務核對，使用者身分取自登入狀態。
CREATE TABLE group_invites (
  id TEXT NOT NULL UNIQUE,
  token_hash TEXT PRIMARY KEY CHECK (length(token_hash) = 64 AND token_hash NOT GLOB '*[^0-9a-f]*'),
  group_id TEXT NOT NULL REFERENCES groups(id),
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  used_at INTEGER,
  used_by TEXT REFERENCES users(id),
  CHECK ((used_at IS NULL) = (used_by IS NULL)),
  CHECK (used_at IS NULL OR (revoked_at IS NULL AND used_at < expires_at))
) STRICT;
-- 核銷只需 UPDATE group_invites SET used_by=?, used_at=unixepoch() WHERE token_hash=?。
-- 服務確認恰好一列更新。成員新增失敗會一併撤銷核銷。
CREATE TRIGGER check_invite BEFORE UPDATE ON group_invites
WHEN OLD.used_at IS NOT NULL OR OLD.revoked_at IS NOT NULL
  OR NEW.token_hash <> OLD.token_hash OR NEW.group_id <> OLD.group_id
  OR NEW.expires_at <> OLD.expires_at OR (NEW.used_at IS NOT NULL AND NEW.used_at <> unixepoch())
BEGIN SELECT RAISE(ABORT,'邀請不可再次使用或更改'); END;
CREATE TRIGGER accept_invite AFTER UPDATE OF used_by ON group_invites
WHEN NEW.used_by IS NOT NULL
BEGIN
  INSERT INTO members(group_id,user_id,turn)
  SELECT NEW.group_id,NEW.used_by,COALESCE(MAX(turn)+1,0)
  FROM members WHERE group_id=NEW.group_id
  ON CONFLICT(group_id,user_id) DO UPDATE SET joined=1,active=1,turn=excluded.turn
    WHERE members.joined=0;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT,'已加入過此群組') END;
END;

CREATE TABLE requests (
  group_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  buyer_id TEXT NOT NULL,
  item TEXT NOT NULL CHECK (length(trim(item)) > 0),
  platform TEXT NOT NULL DEFAULT 'shopee' CHECK (platform IN ('shopee','coupang')),
  url TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  idempotency_key TEXT NOT NULL CHECK (length(trim(idempotency_key)) > 0),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','delivered','cancelled','unmatched')),
  PRIMARY KEY (group_id,request_id),
  UNIQUE (group_id,idempotency_key),
  FOREIGN KEY (group_id,buyer_id) REFERENCES members(group_id,user_id)
) STRICT;
CREATE TABLE assignments (
  id INTEGER PRIMARY KEY,
  group_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  rule TEXT NOT NULL CHECK (rule IN ('rotate','points','reserved')),
  status TEXT NOT NULL DEFAULT 'assigned' CHECK (status IN ('assigned','failed','delivered')),
  UNIQUE (group_id,request_id,provider_id),
  FOREIGN KEY (group_id,request_id) REFERENCES requests(group_id,request_id),
  FOREIGN KEY (group_id,provider_id) REFERENCES members(group_id,user_id)
) STRICT;
CREATE UNIQUE INDEX one_assignment ON assignments(group_id,request_id) WHERE status <> 'failed';
CREATE UNIQUE INDEX one_pending_per_group ON assignments(group_id) WHERE status='assigned';
CREATE INDEX requests_queue ON requests(group_id,status,created_at);
CREATE INDEX assigned_user ON assignments(group_id,provider_id,status);
CREATE INDEX by_user ON members(user_id,joined);
CREATE TABLE outcomes (
  group_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','rejected','unknown','reversed')),
  PRIMARY KEY (group_id,request_id),
  FOREIGN KEY (group_id,request_id) REFERENCES requests(group_id,request_id)
) STRICT;
CREATE TABLE point_events (
  group_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  kind TEXT NOT NULL CHECK (kind IN ('earn','spend','reverse')),
  delta INTEGER NOT NULL CHECK (delta = CASE kind WHEN 'earn' THEN 1 ELSE -1 END),
  PRIMARY KEY (group_id,request_id,kind),
  FOREIGN KEY (group_id,request_id) REFERENCES outcomes(group_id,request_id),
  FOREIGN KEY (group_id,user_id) REFERENCES members(group_id,user_id)
) STRICT;

-- 需求只能從開放走向終態。已指派時，需先將該次嘗試標記失敗才能取消或改派。
CREATE TRIGGER new_request BEFORE INSERT ON requests WHEN NEW.status <> 'open'
BEGIN SELECT RAISE(ABORT,'需求必須從開放開始'); END;
CREATE TRIGGER close_request BEFORE UPDATE ON requests
WHEN OLD.status <> 'open' OR NEW.status = 'open'
  OR (NEW.group_id,NEW.request_id,NEW.buyer_id,NEW.item,NEW.idempotency_key,NEW.note,NEW.url,NEW.created_at,NEW.platform)
  <> (OLD.group_id,OLD.request_id,OLD.buyer_id,OLD.item,OLD.idempotency_key,OLD.note,OLD.url,OLD.created_at,OLD.platform)
  OR EXISTS (SELECT 1 FROM assignments WHERE group_id=OLD.group_id
    AND request_id=OLD.request_id AND status='assigned')
  OR (NEW.status='delivered') <> EXISTS (SELECT 1 FROM assignments WHERE group_id=OLD.group_id
    AND request_id=OLD.request_id AND status='delivered')
BEGIN SELECT RAISE(ABORT,'需求不可修改或直接結案'); END;

CREATE TRIGGER assign_member BEFORE INSERT ON assignments
WHEN NEW.status <> 'assigned' OR NOT EXISTS (
  SELECT 1 FROM requests r JOIN members m ON m.group_id=r.group_id
  JOIN groups g ON g.id=r.group_id
  WHERE r.group_id=NEW.group_id AND r.request_id=NEW.request_id AND r.status='open'
    AND m.user_id=NEW.provider_id AND m.user_id<>r.buyer_id AND m.active=1 AND m.joined=1
    AND (g.mode='rotate')=(NEW.rule='rotate')
)
BEGIN SELECT RAISE(ABORT,'無法指派此需求或推薦者'); END;
CREATE TRIGGER check_assignment BEFORE UPDATE ON assignments
WHEN OLD.status <> 'assigned' OR NEW.status = 'assigned'
  OR (NEW.id,NEW.group_id,NEW.request_id,NEW.provider_id,NEW.rule)
  <> (OLD.id,OLD.group_id,OLD.request_id,OLD.provider_id,OLD.rule)
  OR (NEW.status='delivered' AND NOT EXISTS (
    SELECT 1 FROM members WHERE group_id=NEW.group_id AND user_id=NEW.provider_id AND active=1 AND joined=1))
BEGIN SELECT RAISE(ABORT,'不可更換指派內容或重複交付'); END;

-- 失敗不消耗輪次。交付成功才排到隊尾，且只有積分優先場次會用掉一分。
CREATE TRIGGER deliver AFTER UPDATE OF status ON assignments WHEN NEW.status='delivered'
BEGIN
  UPDATE requests SET status='delivered' WHERE group_id=NEW.group_id AND request_id=NEW.request_id;
  INSERT INTO outcomes(group_id,request_id) VALUES (NEW.group_id,NEW.request_id);
  UPDATE members SET turn=(SELECT MAX(turn)+1 FROM members WHERE group_id=NEW.group_id)
    WHERE group_id=NEW.group_id AND user_id=NEW.provider_id;
  INSERT INTO point_events(group_id,request_id,user_id,kind,delta)
    SELECT group_id,NEW.request_id,user_id,'spend',-1 FROM members
    WHERE group_id=NEW.group_id AND user_id=NEW.provider_id AND NEW.rule='points' AND points>0;
END;
CREATE TRIGGER new_outcome BEFORE INSERT ON outcomes
WHEN NEW.status <> 'pending' OR NOT EXISTS (SELECT 1 FROM requests
  WHERE group_id=NEW.group_id AND request_id=NEW.request_id AND status='delivered')
BEGIN SELECT RAISE(ABORT,'成功交付後才能建立待核對結果'); END;
CREATE TRIGGER check_outcome BEFORE UPDATE ON outcomes
WHEN (NEW.group_id,NEW.request_id) <> (OLD.group_id,OLD.request_id) OR NOT (
  (OLD.status='pending' AND NEW.status IN ('confirmed','rejected','unknown'))
  OR (OLD.status='confirmed' AND NEW.status='reversed'))
BEGIN SELECT RAISE(ABORT,'核對結果不可重複或跳級處理'); END;

-- 依交付當時的規則判斷。滿三分不再加分，沖回只對應原本實際入帳的紀錄。
CREATE TRIGGER award AFTER UPDATE OF status ON outcomes WHEN NEW.status='confirmed'
BEGIN
  INSERT INTO point_events(group_id,request_id,user_id,kind,delta)
    SELECT r.group_id,r.request_id,r.buyer_id,'earn',1 FROM requests r
    JOIN assignments a USING (group_id,request_id)
    JOIN members m ON m.group_id=r.group_id AND m.user_id=r.buyer_id
    WHERE r.group_id=NEW.group_id AND r.request_id=NEW.request_id
      AND a.status='delivered' AND a.rule IN ('points','reserved') AND m.points<3;
END;
CREATE TRIGGER reverse_award AFTER UPDATE OF status ON outcomes WHEN NEW.status='reversed'
BEGIN
  INSERT INTO point_events(group_id,request_id,user_id,kind,delta)
    SELECT group_id,request_id,user_id,'reverse',-1 FROM point_events
    WHERE group_id=NEW.group_id AND request_id=NEW.request_id AND kind='earn';
END;
-- 避免誤寫到其他成員，或在沒有原始入帳的情況下沖回。
CREATE TRIGGER check_event BEFORE INSERT ON point_events
WHEN NOT EXISTS (
  SELECT 1 FROM outcomes o JOIN requests r USING (group_id,request_id)
  JOIN assignments a USING (group_id,request_id)
  JOIN members m ON m.group_id=o.group_id AND m.user_id=NEW.user_id
  WHERE o.group_id=NEW.group_id AND o.request_id=NEW.request_id AND a.status='delivered'
    AND a.rule<>'rotate' AND (
      (NEW.kind='spend' AND a.rule='points' AND o.status='pending' AND m.points>0 AND m.user_id=a.provider_id)
      OR (NEW.kind='earn' AND o.status='confirmed' AND m.user_id=r.buyer_id)
      OR (NEW.kind='reverse' AND o.status='reversed' AND m.user_id=r.buyer_id
        AND EXISTS (SELECT 1 FROM point_events e WHERE e.group_id=o.group_id
          AND e.request_id=o.request_id AND e.kind='earn' AND e.user_id=m.user_id))
    )
)
BEGIN SELECT RAISE(ABORT,'點數異動與指派或核對結果不符'); END;
CREATE TRIGGER apply_balance AFTER INSERT ON point_events
BEGIN
  UPDATE members SET points=points+NEW.delta WHERE group_id=NEW.group_id AND user_id=NEW.user_id;
END;
CREATE INDEX member_events ON point_events(group_id,user_id);
CREATE TRIGGER initial_balance BEFORE INSERT ON members WHEN NEW.points<>0
BEGIN SELECT RAISE(ABORT,'新成員應從零分開始'); END;
CREATE TRIGGER check_balance BEFORE UPDATE OF points ON members
WHEN NEW.points<>COALESCE((SELECT SUM(delta) FROM point_events
  WHERE group_id=NEW.group_id AND user_id=NEW.user_id),0)
BEGIN SELECT RAISE(ABORT,'餘額與點數紀錄不符'); END;
CREATE TRIGGER no_event_edit BEFORE UPDATE ON point_events
BEGIN SELECT RAISE(ABORT,'點數紀錄不可修改'); END;
CREATE TRIGGER no_event_delete BEFORE DELETE ON point_events
BEGIN SELECT RAISE(ABORT,'點數紀錄不可刪除'); END;

-- @migration
-- 第 2 版。會員復原資料只保留單一連結的雜湊。
CREATE TABLE IF NOT EXISTS password_resets (
  user_id TEXT PRIMARY KEY REFERENCES credentials(user_id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK (expires_at > created_at)
) STRICT;
CREATE INDEX IF NOT EXISTS reset_expiry ON password_resets(expires_at);

-- @migration
-- 第 3 版。Google 的 sub 是穩定識別碼。每位站內會員最多綁定一個 Google 帳號。
CREATE TABLE IF NOT EXISTS google_identities (
  user_id TEXT PRIMARY KEY REFERENCES credentials(user_id) ON DELETE CASCADE,
  sub TEXT NOT NULL UNIQUE CHECK (length(sub) BETWEEN 1 AND 255),
  linked_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

-- @migration
-- 第 4 版。舊訂單沒有商品金額，沿用舊帳。新訂單以整數元輸入，分潤以百分之一元記帳。
ALTER TABLE requests ADD COLUMN price INTEGER CHECK(price BETWEEN 1 AND 10000000);
ALTER TABLE requests ADD COLUMN estimate INTEGER GENERATED ALWAYS AS (price * 5) VIRTUAL;
ALTER TABLE outcomes ADD COLUMN paid INTEGER CHECK(paid BETWEEN 1 AND 10000000);
ALTER TABLE outcomes ADD COLUMN commission INTEGER GENERATED ALWAYS AS (paid * 5) VIRTUAL;
CREATE TRIGGER fixed_price BEFORE UPDATE OF price ON requests
WHEN NEW.price IS NOT OLD.price
BEGIN SELECT RAISE(ABORT,'送出後不能變更商品金額'); END;
CREATE TRIGGER check_paid BEFORE UPDATE ON outcomes
WHEN (OLD.status='confirmed' AND NEW.paid IS NOT OLD.paid)
  OR (NEW.status NOT IN ('confirmed','reversed') AND NEW.paid IS NOT NULL)
  OR (NEW.status='confirmed' AND NOT EXISTS (
    SELECT 1 FROM requests r WHERE r.group_id=NEW.group_id AND r.request_id=NEW.request_id
    AND ((r.price IS NULL AND NEW.paid IS NULL) OR NEW.paid BETWEEN 1 AND r.price)))
BEGIN SELECT RAISE(ABORT,'實付金額與訂單不符'); END;

-- 交付只移動輪序。僅舊版未完成的單繼續走舊制觸發器。
DROP TRIGGER deliver;
CREATE TRIGGER deliver AFTER UPDATE OF status ON assignments WHEN NEW.status='delivered'
BEGIN
  UPDATE requests SET status='delivered' WHERE group_id=NEW.group_id AND request_id=NEW.request_id;
  INSERT INTO outcomes(group_id,request_id) VALUES (NEW.group_id,NEW.request_id);
  UPDATE members SET turn=(SELECT MAX(turn)+1 FROM members WHERE group_id=NEW.group_id)
    WHERE group_id=NEW.group_id AND user_id=NEW.provider_id;
  INSERT INTO point_events(group_id,request_id,user_id,kind,delta)
    SELECT m.group_id,r.request_id,m.user_id,'spend',-1 FROM members m JOIN requests r USING(group_id)
    WHERE m.group_id=NEW.group_id AND m.user_id=NEW.provider_id AND NEW.rule='points'
      AND m.points>0 AND r.request_id=NEW.request_id AND r.price IS NULL;
END;
DROP TRIGGER award;
CREATE TRIGGER award AFTER UPDATE OF status ON outcomes WHEN NEW.status='confirmed' AND NEW.paid IS NULL
BEGIN
  INSERT INTO point_events(group_id,request_id,user_id,kind,delta)
    SELECT r.group_id,r.request_id,r.buyer_id,'earn',1 FROM requests r
    JOIN assignments a USING (group_id,request_id)
    JOIN members m ON m.group_id=r.group_id AND m.user_id=r.buyer_id
    WHERE r.group_id=NEW.group_id AND r.request_id=NEW.request_id
      AND a.status='delivered' AND a.rule IN ('points','reserved') AND m.points<3;
END;

-- 每筆核准或沖回只寫一次，雙方明細從同一筆分潤產生，避免兩邊不平衡。
CREATE TABLE settlements (
  group_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('confirmed','reversed')),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  PRIMARY KEY(group_id,request_id,state),
  FOREIGN KEY(group_id,request_id) REFERENCES outcomes(group_id,request_id)
) STRICT;
CREATE TRIGGER settle_value AFTER UPDATE OF status ON outcomes
WHEN NEW.paid IS NOT NULL AND NEW.status IN ('confirmed','reversed')
  AND EXISTS (SELECT 1 FROM assignments WHERE group_id=NEW.group_id AND request_id=NEW.request_id
    AND status='delivered' AND rule<>'rotate')
BEGIN
  INSERT INTO settlements(group_id,request_id,state) VALUES (NEW.group_id,NEW.request_id,NEW.status);
END;
CREATE TRIGGER immutable_settlement BEFORE UPDATE ON settlements
BEGIN SELECT RAISE(ABORT,'結算紀錄不可修改'); END;
CREATE TRIGGER keep_settlement BEFORE DELETE ON settlements
BEGIN SELECT RAISE(ABORT,'結算紀錄不可刪除'); END;

CREATE VIEW ledger AS
  SELECT group_id,request_id,user_id,created_at,kind,delta*100 AS cents,0 AS version,rowid AS seq FROM point_events
  UNION ALL
  SELECT s.group_id,s.request_id,CASE side WHEN 1 THEN r.buyer_id ELSE a.provider_id END,s.created_at,
    CASE WHEN side=1 THEN iif(state='confirmed','earn','reverse') ELSE iif(state='confirmed','spend','restore') END,
    side * iif(state='confirmed',o.commission,-o.commission),1,s.rowid
  FROM settlements s JOIN outcomes o USING(group_id,request_id) JOIN requests r USING(group_id,request_id)
    JOIN assignments a USING(group_id,request_id) CROSS JOIN (SELECT 1 AS side UNION ALL SELECT -1)
  WHERE a.status='delivered';

-- 待核對的分潤先保留，以免同一筆可用額重複配對。
CREATE VIEW balances AS
  SELECT m.group_id,m.user_id,
    coalesce((SELECT sum(cents) FROM ledger l WHERE l.group_id=m.group_id AND l.user_id=m.user_id),0) AS balance,
    coalesce((SELECT sum(r.estimate) FROM assignments a JOIN requests r USING(group_id,request_id)
      JOIN outcomes o USING(group_id,request_id)
      WHERE a.group_id=m.group_id AND a.provider_id=m.user_id AND a.rule<>'rotate'
        AND a.status='delivered' AND o.status='pending'),0) AS held
  FROM members m;
