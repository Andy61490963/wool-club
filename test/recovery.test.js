import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { accounts } from '../lib/accounts.js';

const schema = readFileSync(new URL('../lib/schema.sql',import.meta.url),'utf8');
const owner = { name:'測試甲', email:'alpha@example.invalid', password:'僅供測試的原始密碼' };
const other = { name:'測試乙', email:'beta@example.invalid', password:'另一個測試會員的密碼' };
const reset = (token,password='測試用的新密碼一') => ({ token,password,confirmPassword:password });
const invalid = { status:400, message:'重設連結無效或已過期，請重新申請' };

async function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  // 在單一記憶體資料庫控制時間，讓第 60 秒與第 900 秒的測試不必真的等候。
  let now = 1800000000;
  db.function('unixepoch',() => now);
  db.exec(schema);
  const api = accounts(db);
  const first = await api.register(owner);
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM password_resets').get().n;
  return { db,api,first,count,advance:seconds => { now += seconds; } };
}

test('復原連結只存雜湊，正規化信箱後限每分鐘一次，新連結取代舊連結',async t => {
  const { db,api,advance,count } = await setup(t);
  assert.throws(() => api.requestReset({ email:'不是信箱' }),{ status:400 });
  assert.equal(api.requestReset(other),null);
  assert.equal(count(),0);
  const link = api.requestReset({ email:' ALPHA@EXAMPLE.INVALID ' });
  assert.equal(link.email,owner.email);
  assert.equal(/^[A-Za-z0-9_-]{43}$/.test(link.token),true);
  const row = db.prepare('SELECT token_hash,created_at,expires_at FROM password_resets').get();
  assert.equal(row.token_hash,createHash('sha256').update(link.token).digest('hex'));
  assert.equal(link.expiresAt,row.created_at+900);
  assert.equal(link.expiresAt,row.expires_at);
  advance(59);
  assert.equal(api.requestReset(owner),null);
  advance(1);
  const newer = api.requestReset(owner);
  assert.equal(newer.expiresAt,link.expiresAt+60);
  assert.equal(count(),1);
  await assert.rejects(api.resetPassword(reset(link.token)),invalid);
  api.cancelReset(link.token);
  assert.equal(count(),1);
  api.cancelReset(newer.token);
  assert.equal(count(),0);
  await assert.rejects(api.resetPassword(reset(newer.token)),invalid);
  assert.ok(api.requestReset(owner));
});

test('新密碼長度、重複確認與沿用原密碼的檢核失敗，都不消耗連結或登出',async t => {
  const { api,first,count } = await setup(t);
  const { token } = api.requestReset(owner);
  for (const body of [
    reset(token,'1234567'), reset(token,' '.repeat(8)), reset(token,'長'.repeat(129)),
    reset(token,owner.password), { ...reset(token),confirmPassword:'另一組不同的密碼' },
    { token,password:'只輸入了一次新密碼' }
  ]) {
    await assert.rejects(api.resetPassword(body),{ status:400 });
  }
  await assert.rejects(api.resetPassword(reset(null)),invalid);
  assert.equal(count(),1);
  assert.deepEqual(api.user(first.token),first.user);
  await api.resetPassword(reset(token));
  assert.equal(count(),0);
});

test('重設成功會登出本人所有裝置，其他會員的連結和登入狀態不受影響',async t => {
  const { api,first,count } = await setup(t);
  const second = await api.login(owner);
  const unrelated = await api.register(other);
  const body = reset(api.requestReset(owner).token);
  const later = api.requestReset(other);
  assert.equal(count(),2);
  await api.resetPassword(body);
  assert.equal(count(),1);
  assert.equal(api.user(first.token),null);
  assert.equal(api.user(second.token),null);
  assert.deepEqual(api.user(unrelated.token),unrelated.user);
  await assert.rejects(api.resetPassword(body),invalid);
  await assert.rejects(api.login(owner),{ status:401 });
  const signedIn = await api.login({ email:owner.email,password:body.password });
  assert.deepEqual(signedIn.user,first.user);
  api.cancelReset(later.token);
  assert.equal(count(),0);
});

test('連結在密碼運算期間屆滿也無法核銷，下次申請時自動清除過期紀錄',async t => {
  const { api,advance,first,count } = await setup(t);
  const body = reset(api.requestReset(owner).token);
  advance(899);
  const pending = api.resetPassword(body);
  advance(1);
  await assert.rejects(pending,invalid);
  await assert.rejects(api.resetPassword(body),invalid);
  assert.deepEqual(api.user(first.token),first.user);
  assert.equal(api.requestReset(other),null);
  assert.equal(count(),0);
});

test('兩筆重設同時提交只可成功一次，後完成的請求不能覆蓋密碼',async t => {
  const { api,count } = await setup(t);
  const { token } = api.requestReset(owner);
  const forms = [reset(token),reset(token,'測試用的新密碼二')];
  const results = await Promise.allSettled(forms.map(body => api.resetPassword(body)));
  const winner = results.findIndex(r => r.status==='fulfilled');
  assert.ok(winner>=0);
  assert.equal(results[1-winner].status,'rejected');
  assert.equal(results[1-winner].reason.status,400);
  assert.equal(count(),0);
  await api.login({ email:owner.email,password:forms[winner].password });
});

test('登入驗證途中完成換密碼時，舊密碼無法取得新工作階段',async t => {
  const { db,api,first } = await setup(t);
  const next = await api.register(other);
  const pending = api.login(owner);
  // 以記憶體內另一筆測試雜湊模擬已提交的重設，固定兩個請求的先後順序。
  db.prepare(`UPDATE credentials SET password_hash=(SELECT password_hash FROM credentials
    WHERE user_id=?) WHERE user_id=?`).run(next.user.id,first.user.id);
  db.prepare('DELETE FROM sessions WHERE user_id=?').run(first.user.id);
  await assert.rejects(pending,{ status:401 });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id=?').get(first.user.id).n,0);
});

test('清除工作階段失敗時，核銷和密碼變更會一同回滾',async t => {
  const { db,api,first,count } = await setup(t);
  const body = reset(api.requestReset(owner).token);
  db.exec(`CREATE TRIGGER fail_logout BEFORE DELETE ON sessions
    BEGIN SELECT RAISE(ABORT,'模擬寫入失敗'); END;`);
  await assert.rejects(api.resetPassword(body),/模擬寫入失敗/);
  assert.equal(count(),1);
  assert.deepEqual(api.user(first.token),first.user);
  await api.login(owner);
  db.exec('DROP TRIGGER fail_logout');
  await api.resetPassword(body);
  assert.equal(count(),0);
});
