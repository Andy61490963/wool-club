import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { accounts } from '../lib/accounts.js';
import { transaction } from '../lib/common.js';

// 全部使用合成資料與記憶體資料庫，不連線到 Google，也不寄信。
const schema = readFileSync(new URL('../lib/schema.sql',import.meta.url),'utf8');
const gmail = { sub:'mock-identity-1',email:'Example.Test+Wool@GMAIL.com',email_verified:true,name:' 測試甲 ' };
const org = { sub:'mock-identity-2',email:'test@example.invalid',email_verified:true,hd:'EXAMPLE.INVALID' };
const local = { name:'站內暱稱',email:org.email,password:'測試用的站內密碼' };

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(schema);
  return { db,api:accounts(db) };
}

test('新 Google 會員可登入，重複登入只按 sub 辨識，站內信箱與暱稱不受影響',t => {
  const { db,api } = fixture(t);
  const first = api.googleLogin(gmail);
  assert.deepEqual(first.user,{ id:first.user.id,name:'測試甲',email:gmail.email.toLowerCase() });
  assert.deepEqual(api.user(first.token),first.user);
  assert.equal(api.googleLinked(first.user.id),true);
  const group = transaction(db,() => api.create(first.user.id,{ name:'群組甲' }));
  const later = api.googleLogin({ ...org,sub:gmail.sub,name:'改名' });
  assert.deepEqual(later.user,first.user);
  assert.deepEqual(api.groups(later.user.id).map(g => g.id),[group.id]);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n,1);
  assert.equal(first.token === later.token,false);
  api.logout(first.token);
  assert.equal(api.user(first.token),null);
  assert.deepEqual(api.user(later.token),later.user);
});

test('組織帳號須符合管理網域，省略名稱時不公開信箱，過長暱稱不切斷字元',t => {
  const { api } = fixture(t);
  const { user } = api.googleLogin(org);
  assert.equal(user.name,'Google 會員');
  const long = api.googleLogin({ ...gmail,name:'長'.repeat(23)+'🐑' });
  assert.equal(long.user.name,'長'.repeat(23));
});

test('拒絕未驗證、第三方與組織網域不符的信箱，既有綁定也需每次驗證',t => {
  const { api,db } = fixture(t);
  for (const changes of [
    { email_verified:false }, { email_verified:'true' }, { email_verified:undefined },
    { hd:undefined }, { hd:'invalid' }, { hd:'elsewhere.example.invalid' },
    { hd:undefined,email:'member@gmail.com.invalid' }
  ]) {
    assert.throws(() => api.googleLogin({ ...org,...changes }),{ status:403 });
  }
  for (const sub of [null,42,'','a b','z'.repeat(256)]) {
    assert.throws(() => api.googleLogin({ ...org,sub }),{ status:400 });
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM credentials').get().n,0);
  api.googleLogin(org);
  assert.throws(() => api.googleLogin({ ...org,email_verified:false }),{ status:403 });
  assert.throws(() => api.googleLogin({ ...org,hd:undefined }),{ status:403 });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n,1);
});

test('同信箱既有會員不自動合併，登入後可重複綁定同一 Google 身分並保留密碼',async t => {
  const { api,db } = fixture(t);
  const { user,token } = await api.register(local);
  assert.equal(api.googleLinked(user.id),false);
  assert.throws(() => api.googleLogin({ ...org,email:org.email.toUpperCase() }),{
    status:409,message:/原本的密碼登入.*綁定/
  });
  assert.equal(api.googleLinked(user.id),false);
  assert.throws(() => api.linkGoogle(user.id,gmail),{ status:400 });
  assert.throws(() => api.linkGoogle(user.id,{ ...org,hd:undefined }),{ status:403 });
  assert.throws(() => api.linkGoogle(user.id,{ ...org,email_verified:false }),{ status:403 });
  api.logout(token);
  assert.throws(() => api.linkGoogle(user.id,org),{ status:401 });
  assert.throws(() => api.linkGoogle(null,org),{ status:401 });
  await api.login(local);
  api.linkGoogle(user.id,{ ...org,email:org.email.toUpperCase() });
  api.linkGoogle(user.id,org);
  assert.equal(api.googleLinked(user.id),true);
  assert.deepEqual(api.googleLogin(org).user,user);
  assert.deepEqual((await api.login(local)).user,user);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM google_identities').get().n,1);
});

test('同一 Google 身分或同一站內會員不能綁定另一個帳戶',async t => {
  const { api } = fixture(t);
  const google = api.googleLogin(gmail);
  const { user } = await api.register(local);
  assert.throws(() => api.linkGoogle(user.id,{ ...org,sub:gmail.sub }),{ status:409 });
  assert.equal(api.googleLinked(user.id),false);
  api.linkGoogle(user.id,org);
  assert.throws(() => api.linkGoogle(user.id,{ ...org,sub:'mock-identity-3' }),{ status:409 });
  assert.deepEqual(api.googleLogin(gmail).user,google.user);
  assert.deepEqual(api.googleLogin(org).user,user);
});

test('Google 會員起初沒有站內密碼，透過忘記密碼設定後可使用兩種登入方式',async t => {
  const { api } = fixture(t);
  const { user,token } = api.googleLogin(org);
  await assert.rejects(api.login(local),{ status:401 });
  const info = api.requestReset({ email:user.email });
  await api.resetPassword({ token:info.token,password:local.password,confirmPassword:local.password });
  assert.equal(api.user(token),null);
  assert.deepEqual((await api.login(local)).user,user);
  assert.deepEqual(api.googleLogin(org).user,user);
  assert.equal(api.googleLinked(user.id),true);
});

test('建立工作階段失敗時，新帳戶與 Google 綁定一併回滾',t => {
  const { api,db } = fixture(t);
  db.exec("CREATE TRIGGER refuse BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT,'模擬寫入失敗'); END");
  assert.throws(() => api.googleLogin(org),/模擬寫入失敗/);
  for (const table of ['users','credentials','google_identities','sessions']) {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM '+table).get().n,0);
  }
});
