import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createSite } from '../server.js';

const account = { name: '小安', email: 'ann@example.com', password: 'mock-initial-75' };
const newPassword = 'mock-recovered-26';

// 所有信件只交給測試用收件匣，完全不連接外部郵件服務。
async function withSite(t, run, dbPath = ':memory:') {
  const mail = [];
  const server = createSite({
    dbPath, secure: false,
    sendReset: async ({ email, token, expiresAt }) => { mail.push({ email, token, expiresAt }); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;

  function browser() {
    let cookie = '';
    return async function request(path, body, key) {
      const headers = { Origin: origin, 'Content-Type': 'application/json' };
      if (cookie) headers.Cookie = cookie;
      if (key) headers['Idempotency-Key'] = key;
      const response = await fetch(origin + '/api/' + path, {
        method: body === undefined ? 'GET' : 'POST', headers, body: JSON.stringify(body)
      });
      const next = response.headers.get('set-cookie');
      if (next) cookie = next.split(';')[0];
      const result = await response.json();
      if (!response.ok) throw Object.assign(new Error(path + '　' + result.error), { status: response.status });
      return result;
    };
  }

  async function receive() {
    await t.waitFor(() => assert.ok(mail.length > 0, '尚未收到重設密碼通知'), { timeout: 5000 });
    assert.equal(mail[0].email, account.email);
    assert.ok(mail[0].token);
    assert.ok(mail[0].expiresAt > Math.floor(Date.now() / 1000));
    return mail[0].token;
  }

  try {
    await run({ browser, mail, receive });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

test('忘記密碼對已註冊、未註冊與短時間重複申請回傳相同結果，只寄一封通知', async t => {
  await withSite(t, async ({ browser, mail, receive }) => {
    await browser()('register', account);
    const guest = browser();
    for (const email of [account.email, 'unused@example.com', account.email]) {
      assert.deepEqual(await guest('forgot-password', { email }), { ok: true });
    }
    await receive();
    assert.equal((await guest('me')).user, null);
    assert.equal(mail.length, 1);
  });
});

test('信箱登入後重設密碼，輸入錯誤可重試，完成時各裝置登出且保留會員與群組', async t => {
  await withSite(t, async ({ browser, receive }) => {
    const phone = browser(), desktop = browser(), guest = browser();
    const { user } = await phone('register', account);
    const { id } = await phone('groups', { name: '日用品互助社', mode: 'points' });
    const login = password => desktop('login', { email: account.email, password });
    assert.deepEqual((await login(account.password)).user, user);
    await guest('forgot-password', { email: account.email });
    const token = await receive();
    const checkLink = () => guest('reset-password/check', { token });
    assert.deepEqual(await checkLink(), { valid:true });
    assert.deepEqual(await checkLink(), { valid:true });
    const reset = (password, confirmPassword = password) =>
      guest('reset-password', { token, password, confirmPassword });
    const invalid = error => error.status >= 400 && error.status < 500 && error.status !== 429;
    await assert.rejects(reset('短密碼'), invalid);
    await assert.rejects(reset(newPassword, newPassword + 'x'), invalid);
    for (const device of [phone, desktop]) assert.deepEqual((await device('me')).user, user);

    assert.deepEqual(await reset(newPassword), { ok: true });
    assert.deepEqual(await checkLink(), { valid:false });
    for (const device of [phone, desktop]) assert.equal((await device('me')).user, null);
    await assert.rejects(reset('mock-already-used-39'), invalid);
    await assert.rejects(login(account.password), { status: 401 });
    const profile = await login(newPassword);
    assert.deepEqual(profile.user, user);
    assert.deepEqual(profile.groups.map(g => g.id), [id]);
    assert.equal((await desktop('groups/' + id)).group.role, 'owner');
  });
});

for (const version of [1,2]) test(`第 ${version} 版資料庫升級至第 3 版後可找回密碼，原會員、群組、訂單與積分完整保留`, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wool-recovery-'));
  const dbPath = join(dir, 'migration.sqlite');
  // 僅開啟這次測試新建的暫存檔，修改結構前先關閉 HTTP 服務。
  function inDatabase(fn) {
    const db = new DatabaseSync(dbPath);
    try { fn(db); } finally { db.close(); }
  }
  let user, group, before;
  try {
    await withSite(t, async ({ browser }) => {
      const member = browser();
      user = (await member('register', account)).user;
      group = 'groups/' + (await member('groups', { demo: true, mode: 'points' })).id;
      const { id } = await member(group + '/requests', { item: '咖啡豆', platform: 'coupang' }, 'sample');
      await member(group + '/requests/' + id + '/outcome', { outcome: 'confirmed' });
      before = await member(group);
      assert.equal(before.group.points, 1);
    }, dbPath);
    inDatabase(db => {
      db.exec('DROP TABLE google_identities');
      if (version === 1) db.exec('DROP TABLE password_resets');
      db.exec('PRAGMA user_version=' + version);
    });

    await withSite(t, async ({ browser, receive }) => {
      const member = browser();
      await member('forgot-password', { email: account.email });
      const token = await receive();
      await member('reset-password', { token, password: newPassword, confirmPassword: newPassword });
      const profile = await member('login', { email: account.email, password: newPassword });
      assert.deepEqual(profile.user, user);
      const after = await member(group);
      for (const key of ['group', 'members', 'requests', 'events']) assert.deepEqual(after[key], before[key]);
    }, dbPath);
    inDatabase(db => {
      assert.equal(db.prepare('PRAGMA user_version').get().user_version, 3);
      assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='password_resets'").get());
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM google_identities').get().n,0);
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    });
  } finally {
    for (const ext of ['', '-wal', '-shm']) await rm(dbPath + ext, { force: true });
    await rmdir(dir);
  }
});
