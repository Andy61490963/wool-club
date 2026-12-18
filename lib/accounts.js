import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { check, field, transaction } from './common.js';

const derive = promisify(scrypt);
const digest = value => createHash('sha256').update(value).digest('hex');
const lifetime = 7 * 86400;
const resetLifetime = 15 * 60;
const resetCooldown = 60;
const invalidReset = '重設連結無效或已過期，請重新申請';
const validToken = token => typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token);
const validInvite = 'used_at IS NULL AND revoked_at IS NULL AND expires_at > unixepoch()';

function emailOf(body) {
  const email = field(body?.email, '電子信箱', 254).toLowerCase();
  check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 400, '電子信箱格式不正確');
  return email;
}

function passwordOf(body) {
  const value = body?.password;
  check(typeof value === 'string' && value.length >= 8 && value.length <= 128 && value.trim(),
    400, '密碼需為 8 至 128 字，不能全為空白');
  return value;
}

function passwordKey(password, salt) {
  return derive(password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
}

async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await passwordKey(password,salt);
  return ['scrypt-v1',salt.toString('hex'),key.toString('hex')].join('$');
}

async function matchesPassword(password,stored) {
  // 找不到帳戶也執行相同的密碼運算。
  const [version,salt,hash] = (stored ?? '').split('$');
  const actual = await passwordKey(password, salt ? Buffer.from(salt,'hex') : Buffer.alloc(16));
  const expected = hash ? Buffer.from(hash,'hex') : Buffer.alloc(32);
  return actual.length === expected.length && timingSafeEqual(actual,expected) && version === 'scrypt-v1';
}

// 僅供伺服器驗證過簽章、簽發者與接收者的 Google 身分資料使用。
function googleIdentity(claims) {
  const sub = claims?.sub;
  check(typeof sub === 'string' && /^[\x21-\x7e]{1,255}$/.test(sub),400,'Google 帳號識別碼無效');
  check(claims.email_verified === true,403,'請先完成 Google 信箱驗證');
  const email = emailOf(claims);
  const domain = email.split('@')[1];
  check(domain === 'gmail.com' || (typeof claims.hd === 'string' && claims.hd.toLowerCase() === domain),
    403,'這個信箱需要額外驗證，目前僅支援 Gmail 或由 Google 管理的組織信箱');
  return { sub,email };
}

function googleName(value) {
  // 群內會公開暱稱。未提供名稱時避免拿電子信箱當作預設暱稱。
  const name = typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g,' ').trim() : '';
  return name.slice(0,24).replace(/[\uD800-\uDBFF]$/,'').trim() || 'Google 會員';
}

function validateMode(mode) {
  check(mode === 'points' || mode === 'rotate', 400, '請選擇分潤價值配對或純輪值');
}

function groupInfo(row) {
  return { ...row, active: Boolean(row.active), demo: Boolean(row.demo) };
}

// 查詢只回傳目前帳戶自己的點數。成員目錄另外列出公開欄位。
const mine = `SELECT g.id,g.name,g.mode,g.demo,m.role,m.active,b.balance/100.0 AS points,b.held/100.0 AS held,
    (SELECT COUNT(*) FROM members x WHERE x.group_id=g.id AND x.joined=1) AS count
  FROM members m JOIN groups g ON m.group_id=g.id JOIN balances b ON b.group_id=m.group_id AND b.user_id=m.user_id
  WHERE m.user_id=? AND m.joined=1`;

export function accounts(db) {
  const query = sql => db.prepare(sql);

  function issueSession(user) {
    const token = randomBytes(32).toString('base64url');
    query('DELETE FROM sessions WHERE expires_at<=unixepoch()').run();
    query('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES (?,?,unixepoch()+?)')
      .run(digest(token),user.id,lifetime);
    return { token, user };
  }

  function createUser(email,name,hash) {
    const id = randomUUID();
    query('INSERT INTO users(id,display_name) VALUES (?,?)').run(id,name);
    query('INSERT INTO credentials(user_id,email,password_hash) VALUES (?,?,?)').run(id,email,hash);
    return { id,name,email };
  }

  // 非同步密碼運算在交易外執行，避免占住其他請求的寫入鎖。
  async function register(body) {
    const email = emailOf(body);
    const name = field(body?.name, '顯示名稱', 24);
    const hash = await hashPassword(passwordOf(body));
    return transaction(db, () => {
      check(!query('SELECT 1 FROM credentials WHERE email=?').get(email),409,'這個電子信箱已註冊');
      return issueSession(createUser(email,name,hash));
    });
  }

  function googleLogin(claims) {
    const { sub,email } = googleIdentity(claims);
    return transaction(db, () => {
      const linked = query(`SELECT u.id,u.display_name AS name,c.email FROM google_identities g
        JOIN credentials c USING(user_id) JOIN users u ON u.id=g.user_id
        WHERE g.sub=? AND u.bot=0`).get(sub);
      // 既有綁定只依 sub 登入，信箱或顯示名稱變更不會改寫站內帳戶。
      if (linked) return issueSession({ ...linked });
      check(!query('SELECT 1 FROM credentials WHERE email=?').get(email),
        409,'這個信箱已有會員帳號，請先用原本的密碼登入，再綁定 Google 帳號');
      // 既有資料表不接受空值。此標記永遠無法通過密碼比對，首次重設後才有站內密碼。
      const user = createUser(email,googleName(claims.name),'no-local-password');
      query('INSERT INTO google_identities(user_id,sub) VALUES (?,?)').run(user.id,sub);
      return issueSession(user);
    });
  }

  function linkGoogle(uid,claims) {
    // 呼叫端須以當前已驗證的工作階段提供 uid，不能採用表單指定的會員。
    return transaction(db, () => {
      const owner = typeof uid === 'string' && query(`SELECT c.email FROM credentials c
        JOIN users u ON u.id=c.user_id WHERE c.user_id=? AND u.bot=0
        AND EXISTS (SELECT 1 FROM sessions WHERE user_id=c.user_id AND expires_at>unixepoch())`).get(uid);
      check(owner,401,'請先登入後再綁定 Google 帳號');
      const { sub,email } = googleIdentity(claims);
      check(owner.email.toLowerCase() === email,400,'Google 信箱必須與目前登入的會員信箱相同');
      const linked = query('SELECT user_id,sub FROM google_identities WHERE user_id=? OR sub=?').get(uid,sub);
      if (linked) {
        check(linked.user_id === uid && linked.sub === sub,409,'會員或 Google 帳號已有其他綁定');
        return;
      }
      query('INSERT INTO google_identities(user_id,sub) VALUES (?,?)').run(uid,sub);
    });
  }

  function googleLinked(uid) {
    return typeof uid === 'string' && Boolean(query('SELECT 1 FROM google_identities WHERE user_id=?').get(uid));
  }

  async function login(body) {
    const email = emailOf(body);
    const password = passwordOf(body);
    const lookup = query(`SELECT u.id,u.display_name AS name,c.password_hash
      FROM credentials c JOIN users u ON c.user_id=u.id WHERE c.email=? AND u.bot=0`);
    const row = lookup.get(email);
    check(await matchesPassword(password,row?.password_hash),401,'電子信箱或密碼有誤');
    return transaction(db, () => {
      // 等候密碼運算時可能剛好完成重設。使用舊密碼的請求不能重新取得登入狀態。
      const current = lookup.get(email);
      check(current?.id === row.id && current.password_hash === row.password_hash,401,'電子信箱或密碼有誤');
      return issueSession({ id: current.id, name: current.name, email });
    });
  }

  function requestReset(body) {
    const email = emailOf(body);
    return transaction(db, () => {
      query('DELETE FROM password_resets WHERE expires_at<=unixepoch()').run();
      const token = randomBytes(32).toString('base64url');
      // 同一帳戶在冷卻時間內保留原連結。明碼只交給寄信流程。
      const issued = query(`INSERT INTO password_resets(user_id,token_hash,created_at,expires_at)
        SELECT c.user_id,?,unixepoch(),unixepoch()+? FROM credentials c
        JOIN users u ON u.id=c.user_id WHERE c.email=? AND u.bot=0
        ON CONFLICT(user_id) DO UPDATE SET token_hash=excluded.token_hash,
          created_at=excluded.created_at,expires_at=excluded.expires_at
        WHERE password_resets.created_at<=excluded.created_at-?
        RETURNING expires_at AS expiresAt`).get(digest(token),resetLifetime,email,resetCooldown);
      return issued ? { email,token,expiresAt:issued.expiresAt } : null;
    });
  }

  function cancelReset(token) {
    if (!validToken(token)) return;
    // 寄送失敗時只撤回該封信，保留等待期間已發出的新連結。
    transaction(db, () => { query('DELETE FROM password_resets WHERE token_hash=?').run(digest(token)); });
  }

  function resetAvailable(token) {
    return validToken(token) && Boolean(query(`SELECT 1 FROM password_resets
      WHERE token_hash=? AND expires_at>unixepoch()`).get(digest(token)));
  }

  async function resetPassword(body) {
    check(validToken(body?.token),400,invalidReset);
    const password = passwordOf(body);
    check(password === body.confirmPassword,400,'兩次輸入的新密碼不一致');
    const tokenHash = digest(body.token);
    const row = query(`SELECT r.user_id,c.password_hash FROM password_resets r
      JOIN credentials c USING(user_id) JOIN users u ON u.id=c.user_id
      WHERE r.token_hash=? AND r.expires_at>unixepoch() AND u.bot=0`).get(tokenHash);
    check(row,400,invalidReset);
    check(!await matchesPassword(password,row.password_hash),400,'新密碼不能與原密碼相同');
    const hash = await hashPassword(password);

    // 在同一筆交易內重新確認效期與密碼版本。核銷、換密碼、登出任何一步失敗都會回滾。
    transaction(db, () => {
      const used = query(`DELETE FROM password_resets
        WHERE user_id=? AND token_hash=? AND expires_at>unixepoch()`).run(row.user_id,tokenHash);
      check(used.changes === 1,400,invalidReset);
      const changed = query('UPDATE credentials SET password_hash=? WHERE user_id=? AND password_hash=?')
        .run(hash,row.user_id,row.password_hash);
      check(changed.changes === 1,400,invalidReset);
      query('DELETE FROM sessions WHERE user_id=?').run(row.user_id);
    });
  }

  function user(token) {
    if (!validToken(token)) return null;
    const row = query(`SELECT u.id,u.display_name AS name,c.email FROM sessions s
      JOIN credentials c ON c.user_id=s.user_id JOIN users u ON u.id=s.user_id
      WHERE s.token_hash=? AND s.expires_at>unixepoch() AND u.bot=0`).get(digest(token));
    return row ? { ...row } : null;
  }

  function logout(token) {
    if (!validToken(token)) return;
    transaction(db, () => { query('DELETE FROM sessions WHERE token_hash=?').run(digest(token)); });
  }

  // 以下群組操作由呼叫端包在同一筆同步交易，方便暫停或離群後立即轉派。
  function requireUser(uid) {
    check(typeof uid === 'string' && query('SELECT 1 FROM users WHERE id=? AND bot=0').get(uid),
      401,'請先登入');
  }

  function groups(uid) {
    requireUser(uid);
    return query(mine + ' ORDER BY g.rowid DESC').all(uid).map(groupInfo);
  }

  function access(gid,uid,ownerOnly=false) {
    requireUser(uid);
    const row = typeof gid === 'string' && query(mine + ' AND g.id=?').get(uid,gid);
    check(row,403,'你不是這個群組的成員');
    check(!ownerOnly || row.role === 'owner',403,'只有群主能執行這項操作');
    return groupInfo(row);
  }

  function create(uid,body) {
    requireUser(uid);
    const { mode='points', demo=false } = body ?? {};
    validateMode(mode);
    check(typeof demo === 'boolean',400,'示範群設定有誤');
    const name = field(body?.name,'群組名稱',40,demo) || '體驗互助社';
    const id = randomUUID();
    query('INSERT INTO groups(id,name,mode,demo) VALUES (?,?,?,?)').run(id,name,mode,Number(demo));
    const add = query('INSERT INTO members(group_id,user_id,role,turn) VALUES (?,?,?,?)');
    add.run(id,uid,'owner',0);
    if (demo) {
      const bot = query('INSERT INTO users(id,display_name,bot) VALUES (?,?,1)');
      ['小麥','阿栗','小悠'].forEach((label,i) => {
        const botId = randomUUID();
        bot.run(botId,label);
        add.run(id,botId,'member',i+1);
      });
    }
    return { id };
  }

  function view(gid,uid) {
    const group = access(gid,uid);
    const members = query(`SELECT u.id,u.display_name AS name,m.role,m.active,u.bot,m.turn,
      (SELECT COUNT(*) FROM assignments WHERE group_id=m.group_id AND provider_id=u.id
        AND status='delivered') AS count
      FROM members m JOIN users u ON u.id=m.user_id
      WHERE m.group_id=? AND m.joined=1 ORDER BY m.turn`).all(gid)
      .map(row => ({ ...row, active: Boolean(row.active), bot: Boolean(row.bot) }));
    const invites = group.role === 'owner'
      ? query('SELECT id,expires_at AS expiresAt FROM group_invites WHERE group_id=? AND '
          + validInvite + ' ORDER BY rowid DESC').all(gid).map(row => ({ ...row }))
      : [];
    return { group,members,invites };
  }

  function invite(gid,uid) {
    const group = access(gid,uid,true);
    check(!group.demo,409,'私人示範群無法邀請其他人');
    const id = randomUUID();
    const code = randomBytes(16).toString('base64url');
    const { expiresAt } = query(`INSERT INTO group_invites(id,token_hash,group_id,expires_at)
      VALUES (?,?,?,unixepoch()+86400) RETURNING expires_at AS expiresAt`).get(id,digest(code),gid);
    return { id,code,expiresAt };
  }

  function revoke(gid,uid,inviteId) {
    access(gid,uid,true);
    const result = query('UPDATE group_invites SET revoked_at=unixepoch() WHERE group_id=? AND id=? AND '
      + validInvite).run(gid,field(inviteId,'邀請識別碼',64));
    check(result.changes === 1,404,'找不到有效的邀請');
  }

  function join(uid,code) {
    requireUser(uid);
    const hash = digest(field(code,'邀請碼',128));
    const invalid = '邀請碼無效、已使用或已過期';
    const row = query(`SELECT i.group_id AS id FROM group_invites i JOIN groups g ON g.id=i.group_id
      WHERE g.demo=0 AND i.token_hash=? AND ` + validInvite).get(hash);
    check(row,400,invalid);
    check(!query('SELECT 1 FROM members WHERE group_id=? AND user_id=? AND joined=1').get(row.id,uid),
      409,'你已在這個群組中');
    // 核銷觸發器負責新增成員，重新入群則保留既有的點數與歷史。
    const used = query('UPDATE group_invites SET used_by=?,used_at=unixepoch() WHERE token_hash=? AND '
      + validInvite).run(uid,hash);
    check(used.changes === 1,400,invalid);
    return { id: row.id };
  }

  function stop(gid,uid) {
    query(`UPDATE assignments SET status='failed'
      WHERE group_id=? AND provider_id=? AND status='assigned'`).run(gid,uid);
  }

  function active(gid,uid,enabled) {
    access(gid,uid);
    check(typeof enabled === 'boolean',400,'接案設定有誤');
    if (!enabled) stop(gid,uid);
    query('UPDATE members SET active=? WHERE group_id=? AND user_id=?').run(Number(enabled),gid,uid);
  }

  function setMode(gid,uid,mode) {
    const group = access(gid,uid,true);
    validateMode(mode);
    if (group.mode === mode) return;
    check(!query("SELECT 1 FROM requests WHERE group_id=? AND status='open'").get(gid),
      409,'群內仍有待處理需求，請完成後再切換配對模式');
    query('UPDATE groups SET mode=? WHERE id=?').run(mode,gid);
  }

  function depart(gid,targetId) {
    const member = query('SELECT role FROM members WHERE group_id=? AND user_id=? AND joined=1')
      .get(gid,targetId);
    check(member,404,'找不到這位群組成員');
    check(member.role !== 'owner',409,'群主不能退出或移除自己');
    const waiting = query(`SELECT 1 FROM requests r LEFT JOIN outcomes o USING (group_id,request_id)
      WHERE r.group_id=? AND r.buyer_id=? AND (r.status='open' OR o.status='pending')`).get(gid,targetId);
    check(!waiting,409,'這位成員還有購買需求，請先取消或完成需求並核對模擬訂單');
    stop(gid,targetId);
    query('UPDATE members SET joined=0,active=0 WHERE group_id=? AND user_id=?').run(gid,targetId);
  }

  function leave(gid,uid) {
    access(gid,uid);
    depart(gid,uid);
  }

  function remove(gid,uid,targetId) {
    const group = access(gid,uid,true);
    check(!group.demo,409,'私人示範群的成員固定');
    depart(gid,field(targetId,'成員識別碼',64));
  }

  return {
    register,login,googleLogin,linkGoogle,googleLinked,user,logout,
    requestReset,cancelReset,resetAvailable,resetPassword,
    groups,create,view,invite,revoke,join,active,setMode,leave,remove
  };
}
