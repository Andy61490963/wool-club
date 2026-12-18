import { randomUUID } from 'node:crypto';
import { check, field } from './common.js';

export function amount(value, max = 10000000) {
  check(Number.isSafeInteger(value) && value >= 1 && value <= max, 400, '金額請填 1 至 ' + max + ' 元的整數');
  return value;
}

function productUrl(platform, value) {
  const input = field(value, '商品網址', 2048, true);
  if (!input) return '';
  // 只驗證台灣站完整商品頁格式，不連線、不解析短網址。
  const path = input.split(/[?#]/, 1)[0].replace(/\/$/, '');
  const shopee = /^https:\/\/shopee\.tw\/(?:product\/[1-9]\d*\/[1-9]\d*|[^\s/\\]+-i\.[1-9]\d*\.[1-9]\d*)$/u;
  const coupang = /^https:\/\/www\.tw\.coupang\.com\/products\/(?:[^\s/\\]+-)?[1-9]\d*$/u;
  const valid = platform === 'shopee' ? shopee : coupang;
  const site = platform === 'shopee' ? '蝦皮' : '酷澎';
  check(valid.test(path) && !/%(?:2f|5c|00)/i.test(path), 400, '請貼上完整的台灣' + site + '商品網址，或留空');
  if (platform === 'shopee') return path;

  // 同一酷澎商品可能有不同規格與賣家。保留選項識別碼，捨棄搜尋及追蹤資訊。
  const query = new URL(input).searchParams;
  const options = new URLSearchParams();
  for (const key of ['itemId', 'vendorItemId']) {
    const values = query.getAll(key);
    if (!values.length) continue;
    check(values.length === 1 && /^[1-9]\d*$/.test(values[0]), 400, '酷澎商品選項編號有誤，請重新複製網址');
    options.set(key, values[0]);
  }
  return options.size ? path + '?' + options : path;
}

// 呼叫端以同一筆交易包住操作和前後的 tick，讓各群組一次只選出一名推薦者。
export function market(db, { now = () => Math.floor(Date.now() / 1000), ttl = 120 } = {}) {
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);

  function member(gid, uid) {
    const row = one('SELECT active FROM members WHERE group_id=? AND user_id=? AND joined=1', gid, uid);
    check(row, 404, '找不到群組');
    return row;
  }

  function create(gid, uid, data, key) {
    member(gid, uid);
    const item = field(data?.item, '商品名稱', 100);
    const note = field(data?.note, '備註', 300, true);
    const { platform = 'shopee' } = data;
    check(platform === 'shopee' || platform === 'coupang', 400, '請選擇蝦皮或酷澎');
    const url = productUrl(platform, data.url);
    const token = field(key, '需求識別碼', 128);
    const price = amount(data.price);
    const old = one(`SELECT request_id,buyer_id,platform,item,url,note,price FROM requests
      WHERE group_id=? AND idempotency_key=?`, gid, token);
    if (old) {
      check(old.buyer_id === uid && old.platform === platform && old.item === item && old.url === url && old.note === note && old.price === price,
        409, '此需求識別碼已使用，請重新送出');
      return { id: old.request_id };
    }
    const id = randomUUID();
    run(`INSERT INTO requests(group_id,request_id,buyer_id,platform,item,url,note,created_at,idempotency_key,price)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, gid, id, uid, platform, item, url, note, now(), token, price);
    return { id };
  }

  function owned(gid, uid, id) {
    member(gid, uid);
    check(typeof id === 'string' && id.length > 0, 400, '請指定需求');
    const row = one(`SELECT r.status,r.price,o.paid,o.status AS outcome FROM requests r
      LEFT JOIN outcomes o USING(group_id,request_id)
      WHERE r.group_id=? AND r.request_id=? AND r.buyer_id=?`, gid, id, uid);
    check(row, 404, '找不到需求');
    return row;
  }

  function cancel(gid, uid, id) {
    const { status } = owned(gid, uid, id);
    if (status === 'cancelled') return;
    check(status === 'open', 409, '此需求已結案，無法取消');
    run("UPDATE assignments SET status='failed' WHERE group_id=? AND request_id=? AND status='assigned'", gid, id);
    run("UPDATE requests SET status='cancelled' WHERE group_id=? AND request_id=?", gid, id);
  }

  function settle(gid, uid, id, outcome, paid) {
    const row = owned(gid, uid, id);
    check(['confirmed', 'unknown', 'rejected', 'reversed'].includes(outcome), 400, '請選擇有效的核對結果');
    const confirm = outcome === 'confirmed' && row.price !== null;
    check(confirm || paid === undefined, 400, '只有新訂單核准時可填寫實付金額');
    const total = confirm ? amount(paid === undefined ? row.price : paid, row.price) : row.paid;
    if (row.outcome === outcome) {
      check(total === row.paid, 409, '這筆訂單已使用其他金額核准');
      return;
    }
    const required = outcome === 'reversed' ? 'confirmed' : 'pending';
    check(row.outcome === required, 409, '這筆需求目前無法進行此核對操作');
    run('UPDATE outcomes SET status=?,paid=? WHERE group_id=? AND request_id=?', outcome, total, gid, id);
  }

  function deliver(gid, assignmentId, requestId) {
    // 交付只保留預估額，示範買家依原價自動核准。
    run("UPDATE assignments SET status='delivered' WHERE group_id=? AND id=?", gid, assignmentId);
    run(`UPDATE outcomes SET status='confirmed',paid=r.price FROM requests r JOIN users u ON u.id=r.buyer_id
      WHERE r.group_id=outcomes.group_id AND r.request_id=outcomes.request_id AND u.bot=1
        AND outcomes.group_id=? AND outcomes.request_id=?`, gid, requestId);
  }

  function act(gid, uid, assignmentId, action) {
    const provider = member(gid, uid);
    check(action === 'deliver' || action === 'decline', 400, '請選擇交付或婉拒');
    check((typeof assignmentId === 'number' || typeof assignmentId === 'string') &&
      /^[1-9]\d*$/.test(assignmentId) && Number.isSafeInteger(Number(assignmentId)), 400, '請指定推薦任務');
    const row = one(`SELECT a.status,a.expires_at,a.request_id,b.joined FROM assignments a
      JOIN requests r USING(group_id,request_id)
      JOIN members b ON b.group_id=r.group_id AND b.user_id=r.buyer_id
      WHERE a.group_id=? AND a.id=? AND a.provider_id=?`, gid, assignmentId, uid);
    check(row, 404, '找不到推薦任務');
    if (row.status === (action === 'deliver' ? 'delivered' : 'failed')) return;
    check(row.status === 'assigned' && row.expires_at > now() && row.joined && provider.active,
      409, '此任務已到期或無法處理，請重新整理');
    if (action === 'deliver') deliver(gid, assignmentId, row.request_id);
    else run("UPDATE assignments SET status='failed' WHERE group_id=? AND id=?", gid, assignmentId);
  }

  function ruleFor(gid) {
    // 每次交付恰好建立一筆核對紀錄。即使後續退貨，也保留原有輪次。
    const { mode } = one('SELECT mode FROM groups WHERE id=?', gid);
    if (mode === 'rotate') return mode;
    const { count } = one('SELECT count(*) AS count FROM outcomes WHERE group_id=?', gid);
    return count % 3 === 2 ? 'reserved' : 'points';
  }

  function candidates(gid, buyer, target = null, requestId = null) {
    // 未指定商品金額時只列輪序。足額選最接近者，不足時選可用額最高者。
    const rank = target === null ? '' : `JOIN balances b USING(group_id,user_id)`;
    const order = target === null ? '' : `CASE WHEN b.balance-b.held>=? THEN 0 ELSE 1 END,
      abs(b.balance-b.held-?),`;
    return all(`SELECT m.user_id,u.bot FROM members m JOIN users u ON u.id=m.user_id ${rank}
      WHERE m.group_id=? AND m.user_id<>? AND m.active=1 AND m.joined=1
        AND NOT EXISTS (SELECT 1 FROM assignments a WHERE a.group_id=m.group_id
          AND a.request_id=? AND a.provider_id=m.user_id AND a.status='failed')
      ORDER BY ${order} m.turn`, gid, buyer, requestId, ...(target === null ? [] : [target,target]));
  }

  function tick(gid) {
    const stamp = now();
    const current = one(`SELECT a.id,a.expires_at,p.joined,p.active,b.joined AS buyerJoined
      FROM assignments a JOIN requests r USING(group_id,request_id)
      JOIN members p ON p.group_id=a.group_id AND p.user_id=a.provider_id
      JOIN members b ON b.group_id=r.group_id AND b.user_id=r.buyer_id
      WHERE a.group_id=? AND a.status='assigned'`, gid);
    const waiting = current && current.expires_at > stamp && current.joined && current.active && current.buyerJoined;
    if (current && !waiting) {
      run("UPDATE assignments SET status='failed' WHERE group_id=? AND id=?", gid, current.id);
    }
    run(`UPDATE requests SET status='cancelled' WHERE group_id=? AND status='open'
      AND NOT EXISTS (SELECT 1 FROM members m WHERE m.group_id=requests.group_id
        AND m.user_id=requests.buyer_id AND m.joined=1)`, gid);
    if (waiting) return;

    // 只巡覽本次進入交易時仍開放的需求。機器人可連續完成，但不會重複建立需求。
    const queued = all(`SELECT r.request_id AS id,r.buyer_id AS buyer,r.estimate,
        (SELECT count(*) FROM assignments a WHERE a.group_id=r.group_id
          AND a.request_id=r.request_id AND a.status='failed') AS failures
      FROM requests r WHERE r.group_id=? AND r.status='open' ORDER BY r.created_at,r.rowid`, gid);
    for (const { id, buyer, failures, estimate } of queued) {
      const rule = ruleFor(gid);
      const target = rule === 'points' ? (estimate ?? 100) : null;
      const provider = failures < 3 && candidates(gid, buyer, target, id)[0];
      if (!provider) {
        run("UPDATE requests SET status='unmatched' WHERE group_id=? AND request_id=?", gid, id);
        continue;
      }
      const { lastInsertRowid } = run(`INSERT INTO assignments
        (group_id,request_id,provider_id,rule,created_at,expires_at) VALUES (?,?,?,?,?,?)`,
        gid, id, provider.user_id, rule, stamp, stamp + ttl);
      if (!provider.bot) return;
      deliver(gid, lastInsertRowid, id);
    }
  }

  function view(gid, uid) {
    member(gid, uid);
    const nextRule = ruleFor(gid);
    const queue = candidates(gid, uid).map(row => row.user_id);
    const rows = all(`SELECT r.request_id AS id,r.platform,r.item,r.url,r.note,r.created_at AS createdAt,
        r.buyer_id AS buyerId,b.display_name AS buyerName,a.provider_id AS providerId,
        p.display_name AS providerName,a.id AS assignmentId,a.expires_at AS expiresAt,
        CASE WHEN r.status='open' THEN coalesce(a.status,'queued') ELSE r.status END AS status,
        r.price,r.estimate/100.0 AS estimate,o.paid,o.commission/100.0 AS commission,a.rule,o.status AS outcome
      FROM requests r JOIN users b ON b.id=r.buyer_id
      LEFT JOIN assignments a ON a.group_id=r.group_id AND a.request_id=r.request_id AND a.status<>'failed'
      LEFT JOIN users p ON p.id=a.provider_id
      LEFT JOIN outcomes o ON o.group_id=r.group_id AND o.request_id=r.request_id
      WHERE r.group_id=? AND (r.buyer_id=? OR a.provider_id=?)
      ORDER BY r.created_at DESC,r.rowid DESC`, gid, uid, uid);
    const requests = rows.filter(row => row.buyerId === uid);
    const tasks = rows.filter(row => row.providerId === uid);
    const events = all(`SELECT e.request_id AS id,r.platform,r.item,e.kind,e.cents/100.0 AS delta,e.created_at AS createdAt,
        e.version=0 AS legacy
      FROM ledger e JOIN requests r USING(group_id,request_id)
      WHERE e.group_id=? AND e.user_id=? ORDER BY e.created_at DESC,e.version DESC,e.seq DESC`, gid, uid);
    return { requests, tasks, events, nextRule, queue };
  }

  return { create, cancel, act, settle, tick, view };
}
