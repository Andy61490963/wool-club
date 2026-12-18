import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, mkdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { accounts } from './lib/accounts.js';
import { googleFlow, googleProvider } from './lib/google.js';
import { market, amount } from './lib/market.js';
import { localMailbox, resendSender, appsScriptMailer } from './lib/mail.js';
import { check, SiteError, transaction } from './lib/common.js';

const root = dirname(fileURLToPath(import.meta.url));
const read = name => readFileSync(resolve(root, name), 'utf8');
const privacyTemplate = read('public/privacy.html');
function privacyPage(email) {
  if (!email || !/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email)) return privacyTemplate;
  return privacyTemplate.replace('<span id="support">網站管理員</span>',
    '<a class="link" href="mailto:'+email+'">'+email+'</a>');
}
const assets = new Map([
  ['/', ['text/html', read('public/index.html')]],
  ['/site.css', ['text/css', read('public/site.css')]],
  ['/views.js', ['text/javascript', read('public/views.js')]],
  ['/site.js', ['text/javascript', read('public/site.js')]]
]);

function database(dbPath) {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;');
  transaction(db, () => {
    const version = db.prepare('PRAGMA user_version').get().user_version;
    const migrations = read('lib/schema.sql').split(/^-- @migration\s*$/m);
    if (version > migrations.length) throw new Error('資料庫版本不相符，請先確認升級步驟。');
    for (const migration of migrations.slice(version)) db.exec(migration);
    db.exec('PRAGMA user_version='+migrations.length);
  });
  return db;
}

function json(res, value, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(value ?? { ok: true }));
}

async function input(req) {
  check(/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? ''), 415, '請使用 JSON 格式');
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    check(length <= 16384, 413, '送出的資料太大');
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
  check(data && typeof data === 'object' && !Array.isArray(data), 400, '請檢查送出的內容');
  return data;
}

function setCookie(res, token, secure) {
  res.appendHeader('Set-Cookie', 'wool_session=' + token +
    '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + (token ? 604800 : 0) + (secure ? '; Secure' : ''));
}

function limiter() {
  const counters = new Map();
  return (key, max) => {
    const now = Date.now();
    if (counters.size > 500) {
      for (const [k,v] of counters) if (v.end <= now) counters.delete(k);
    }
    let counter = counters.get(key);
    if (!counter || counter.end <= now) {
      counter = { count: 0, end: now + 60000 };
      counters.set(key,counter);
    }
    check(++counter.count <= max, 429, '操作太頻繁，請稍等一分鐘再試');
  };
}

export function createSite({
  dbPath = process.env.WOOL_DB || resolve(root, 'data', 'wool.sqlite'),
  secure = process.env.WOOL_SECURE === '1',
  ttl = 120,
  supportEmail = process.env.WOOL_SUPPORT_EMAIL,
  google = googleProvider(process.env),
  scriptMailer,
  sendReset,
  mailMode = process.env.WOOL_MAIL_MODE || 'local'
} = {}) {
  if (!sendReset && mailMode === 'apps-script') {
    scriptMailer ??= appsScriptMailer(process.env);
    sendReset = scriptMailer.send;
  }
  if (!sendReset && mailMode === 'resend') sendReset = resendSender(process.env);
  if (!sendReset && mailMode !== 'local') throw new Error('寄信模式設定有誤');
  const db = database(dbPath);
  const pages = new Map(assets);
  pages.set('/privacy', ['text/html', privacyPage(supportEmail)]);
  const auth = accounts(db);
  const handleGoogle = googleFlow(google,auth,setCookie);
  const shop = market(db, { ttl });
  const mailbox = !sendReset && !secure && dbPath!==':memory:'
    ? localMailbox(resolve(dirname(dbPath),'mail')) : null;
  const deliveryMode = () => {
    if (sendReset) return 'email';
    const bound = server.address()?.address;
    return mailbox && (bound==='127.0.0.1' || bound==='::1') ? 'local' : 'disabled';
  };
  function cleanMail() {
    try {
      db.prepare('DELETE FROM password_resets WHERE expires_at<=unixepoch()').run();
      if (mailbox) mailbox.cleanup(new Set(db.prepare('SELECT token_hash FROM password_resets').all().map(r=>r.token_hash)));
    } catch { console.warn('暫時無法清理過期的重設信。'); }
  }
  cleanMail();
  const housekeeping = setInterval(cleanMail,60000);
  housekeeping.unref();
  async function deliverReset(info) {
    try {
      if (sendReset) await sendReset(info);
      else {
        const {address,port}=server.address();
        const host = address==='::1'?'[::1]':'127.0.0.1';
        mailbox.send(info,'http://'+host+':'+port);
        cleanMail();
      }
    } catch {
      if (db.isOpen) auth.cancelReset(info.token);
      console.warn('重設信未能送出，請檢查網站的寄信設定。');
    }
  }
  const limit = limiter();
  const tx = fn => transaction(db, fn);
  const expired = db.prepare("SELECT DISTINCT group_id FROM assignments WHERE status='assigned' AND expires_at<=unixepoch()");
  const recover = () => {
    for (const { group_id } of expired.all()) tx(() => shop.tick(group_id));
  };
  recover();
  const timer = setInterval(() => {
    try { recover(); } catch (e) { console.error('逾時任務處理失敗', e.message); }
  }, 1500);
  timer.unref();

  async function route(req,res) {
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' data:");
    const path = req.url.split('?')[0];
    const post = req.method === 'POST';
    check(post || req.method === 'GET',405,'不支援的操作');
    if (!post && path === '/healthz') {
      db.prepare('SELECT 1 FROM users LIMIT 1').get();
      return json(res, { ok:true });
    }
    if (!post && pages.has(path)) {
      const [type,content] = pages.get(path);
      res.writeHead(200, { 'Content-Type':type+'; charset=utf-8' });
      return res.end(content);
    }
    if (path === '/favicon.ico') {res.writeHead(204); return res.end();}
    const token = /(?:^|;\s*)wool_session=([^;]+)/.exec(req.headers.cookie || '')?.[1] || '';
    if (!post && (path === '/auth/google/start' || path === '/auth/google/callback')) {
      return handleGoogle(req,res,token);
    }
    check(path.startsWith('/api/'),404,'找不到頁面');
    if (post) {
      const origin = (secure ? 'https://' : 'http://') + req.headers.host;
      check(!req.headers.origin || req.headers.origin === origin,403,'請從本站進行操作');
      check(!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin',403,'請從本站進行操作');
    }
    const body = post ? await input(req) : {};
    if (post && path === '/api/mail/claim' && scriptMailer) {
      const delivery = scriptMailer.claim(body.ticket);
      check(delivery,404,'寄信要求不存在或已過期');
      return json(res,delivery);
    }
    if (!post && path === '/api/recovery-mode') return json(res,{mode:deliveryMode()});
    if (post && path === '/api/forgot-password') {
      limit('forgot:'+req.socket.remoteAddress,12);
      check(deliveryMode()!=='disabled',503,'此環境尚未啟用寄信服務，請聯絡網站管理員。');
      const info=auth.requestReset(body);
      // 不在回應中透露是否有此帳戶，也不等外部郵件服務完成。
      json(res,{ok:true});
      if (info) void deliverReset(info);
      return;
    }
    if (post && path === '/api/reset-password/check') {
      limit('check:'+req.socket.remoteAddress,30);
      return json(res,{valid:auth.resetAvailable(body.token)});
    }
    if (post && path === '/api/reset-password') {
      limit('reset:'+req.socket.remoteAddress,20);
      await auth.resetPassword(body);
      cleanMail();
      setCookie(res,'',secure);
      return json(res,{ok:true});
    }
    const profile = user => {
      const googleEnabled = Boolean(google);
      if (!user) return { user:null,groups:[],googleEnabled };
      const pending = db.prepare("SELECT group_id AS id FROM assignments WHERE provider_id=? AND status='assigned'").all(user.id);
      return { user,googleEnabled,googleLinked:auth.googleLinked(user.id),
        groups:auth.groups(user.id).map(group=>({...group,task:pending.some(row=>row.id===group.id)})) };
    };
    if (post && (path === '/api/register' || path === '/api/login')) {
      limit('auth:' + req.socket.remoteAddress, 30);
      const result = path === '/api/register' ? await auth.register(body) : await auth.login(body);
      if (token) auth.logout(token);
      setCookie(res,result.token,secure);
      return json(res, profile(result.user));
    }
    if (post && path === '/api/logout') {
      if (token) auth.logout(token);
      setCookie(res,'',secure);
      return json(res,{ok:true});
    }
    const user = token ? auth.user(token) : null;
    if (!post && path === '/api/me') return json(res,profile(user));
    check(user,401,'登入已失效，請重新登入');
    const uid=user.id;
    if (post) limit('write:' + uid,120);
    if (post && path === '/api/groups') return json(res,tx(() => auth.create(uid,body)),201);
    if (post && path === '/api/join') {
      limit('join:' + uid,20);
      return json(res,tx(() => auth.join(uid,body.code)));
    }
    const match = /^\/api\/groups\/([\w-]+)(?:\/(.*))?$/.exec(path);
    check(match,404,'找不到群組');
    const [,gid,action=''] = match;
    // 先完成逾時轉派，不讓遲到的交付請求因回滾而復活。
    tx(() => {
      check(db.prepare('SELECT 1 FROM members WHERE group_id=? AND user_id=? AND joined=1').get(gid,uid),404,'找不到群組或已離群');
      shop.tick(gid);
    });
    if (!post && !action) {
      const data = {...auth.view(gid,uid),...shop.view(gid,uid)};
      for(const r of [...data.requests,...data.tasks]) {
        if(r.status === 'delivered') r.link = '#/group/'+gid+'/mock/'+r.id;
      }
      return json(res, { ...data, now: Math.floor(Date.now()/1000) });
    }
    check(post,404,'找不到功能');
    const key = req.headers['idempotency-key'];
    const result = tx(() => {
      let response;
      const parts = action.split('/');
      if(action === 'invites') response = auth.invite(gid,uid);
      else if(/^invites\/[\w-]+\/revoke$/.test(action)) auth.revoke(gid,uid,parts[1]);
      else if(action === 'active') auth.active(gid,uid,body.active);
      else if(action === 'mode') auth.setMode(gid,uid,body.mode);
      else if(action === 'leave') auth.leave(gid,uid);
      else if(/^members\/[\w-]+\/remove$/.test(action)) auth.remove(gid,uid,parts[1]);
      else if(action === 'requests') response = shop.create(gid,uid,body,key);
      else if(/^requests\/[\w-]+\/cancel$/.test(action)) shop.cancel(gid,uid,parts[1]);
      else if(/^requests\/[\w-]+\/outcome$/.test(action)) shop.settle(gid,uid,parts[1],body.outcome,body.paid);
      else if(/^tasks\/\d+\/(decline|deliver)$/.test(action)) shop.act(gid,uid,Number(parts[1]),parts[2]);
      else if(action === 'sample') {
        // 只有私人示範群主能讓虛擬會員發出一筆需求，不能冒用真人。
        const group = auth.view(gid,uid);
        check(group.group.demo && group.group.role === 'owner',403,'僅可在私人示範群操作');
        const bots = group.members.filter(m=>m.bot && m.active);
        check(bots.length,409,'沒有可用的模擬成員');
        const price = amount(body.price === undefined ? 200 : body.price);
        const previous = key && db.prepare('SELECT request_id AS id, platform, price FROM requests r JOIN users u ON r.buyer_id=u.id WHERE r.group_id=? AND u.bot=1 AND r.idempotency_key=?').get(gid,key);
        const platform = body.platform === undefined ? 'shopee' : body.platform;
        if (previous) {
          check(previous.platform === platform && previous.price === price,409,'這筆示範需求的金額或平台不同');
          return {id:previous.id};
        }
        const index = db.prepare('SELECT count(*) AS n FROM requests r JOIN users u ON r.buyer_id=u.id WHERE r.group_id=? AND u.bot=1').get(gid).n;
        const buyer = bots[index % bots.length];
        const item = ['手沖咖啡濾紙','廚房紙巾','無糖燕麥奶','棉質浴巾'][index%4];
        response = shop.create(gid,buyer.id,{item,platform,price,note:'體驗用商品，無須實際購買。'},key || randomUUID());
      } else check(false,404,'找不到功能');
      shop.tick(gid);
      return response || {ok:true};
    });
    return json(res,result);
  }
  const server = createServer((req,res) => route(req,res).catch(e => {
    if (!(e instanceof SiteError)) console.error('處理失敗',e.stack);
    if(!res.headersSent) json(res,{error:e instanceof SiteError ? e.message : '服務處理失敗，請稍後重試'},e instanceof SiteError ? e.status : 500);
    else res.end();
  }));
  server.on('close',()=>{clearInterval(timer);clearInterval(housekeeping);db.close();});
  return server;
}

export function runtimeOptions(env) {
  if (!env.RAILWAY_DEPLOYMENT_ID) return { host: env.HOST || '127.0.0.1' };
  const mount = env.RAILWAY_VOLUME_MOUNT_PATH;
  if (!mount || !isAbsolute(mount) || !statSync(mount, { throwIfNoEntry:false })?.isDirectory()) {
    throw new Error('請先將 Railway 持久磁碟掛載至 /data，以免重新部署時遺失會員和積分。');
  }
  return { host: '0.0.0.0', secure:true, dbPath: resolve(mount, 'wool.sqlite') };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3488);
  const { host, ...options } = runtimeOptions(process.env);
  const server = createSite(options);
  server.on('error', err => {
    console.error(err.code === 'EADDRINUSE' ? '連接埠已被使用。請確認網站是否已啟動，或設定其他 PORT。' : err.message);
    process.exitCode = 1;
  });
  server.listen(port,host,()=>console.log('薅分論羊毛已啟動 http://'+host+':'+port+'/'));
  for (const sig of ['SIGINT','SIGTERM']) process.once(sig,()=>server.close());
}
