import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { accounts } from '../lib/accounts.js';
import { transaction } from '../lib/common.js';

const schema = readFileSync(new URL('../lib/schema.sql',import.meta.url),'utf8');
const fails = (op,status) => assert.throws(op,{ status });

function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(schema);
  const api = accounts(db);
  const run = (sql,...args) => db.prepare(sql).run(...args);
  const one = (sql,...args) => db.prepare(sql).get(...args);
  const tx = fn => transaction(db,fn);
  return { db,api,run,one,tx };
}

function group(t) {
  const fx = setup(t);
  const { db,api,tx,run } = fx;
  db.exec("INSERT INTO users(id,display_name) VALUES ('a','甲'),('b','乙'),('c','丙')");
  const { id } = tx(() => api.create('a',{ name:'測試群' }));
  const add = uid => tx(() => api.join(uid,api.invite(id,'a').code));
  function assign(buyer,provider) {
    run(`INSERT INTO requests(group_id,request_id,buyer_id,item,idempotency_key)
      VALUES (?,'1',?,'模擬品','1')`,id,buyer);
    run(`INSERT INTO assignments(group_id,request_id,provider_id,rule,expires_at)
      VALUES (?,'1',?,'points',unixepoch()+120)`,id,provider);
  }
  return { ...fx,id,add,assign };
}

test('註冊資料驗證與信箱正規化，工作階段可各自登出與過期',async t => {
  const { api,run,one } = setup(t);
  const body = { name:' 測試 ', email:' TEST@example.invalid ', password:' 只用於測試的密碼 ' };
  for (const bad of [{name:''},{email:'缺少網域'},{password:'空'},{password:' '.repeat(8)}]) {
    await assert.rejects(api.register({ ...body,...bad }),{ status:400 });
  }
  const first = await api.register(body);
  assert.deepEqual(first.user,{ id:first.user.id, name:'測試', email:'test@example.invalid' });
  assert.deepEqual(api.user(first.token),first.user);
  assert.equal(api.user(''),null);
  assert.equal(api.user(null),null);
  assert.notEqual(one('SELECT token_hash FROM sessions').token_hash,first.token);
  assert.ok(!one('SELECT password_hash FROM credentials').password_hash.includes(body.password));
  await assert.rejects(api.register({ ...body,email:first.user.email }),{ status:409 });
  assert.equal(one('SELECT COUNT(*) AS n FROM users').n,1);
  await assert.rejects(api.login({ ...body,password:body.password.trim() }),{ status:401 });
  await assert.rejects(api.login({ ...body,email:'none@example.invalid' }),{ status:401 });
  const next = await api.login({ ...body,email:first.user.email });
  assert.notEqual(first.token,next.token);
  api.logout(first.token);
  assert.equal(api.user(first.token),null);
  assert.deepEqual(api.user(next.token),first.user);
  run('UPDATE sessions SET expires_at=unixepoch()');
  assert.equal(api.user(next.token),null);
});

test('示範群專屬三位虛擬成員，只有本人可進入且不能邀請或移除成員',t => {
  const { api,tx,one } = group(t);
  const { id } = tx(() => api.create('a',{ demo:true }));
  const view = api.view(id,'a');
  assert.deepEqual(view.group,{
    id,name:'體驗互助社',mode:'points',role:'owner',active:true,points:0,held:0,demo:true,count:4
  });
  assert.equal(view.members[0].id,'a');
  assert.deepEqual(view.members.map(m => m.turn),[0,1,2,3]);
  assert.deepEqual(view.members.map(m => m.bot),[false,true,true,true]);
  assert.equal(one('SELECT COUNT(*) AS n FROM credentials').n,0);
  fails(() => api.groups(view.members[1].id),401);
  fails(() => api.view(id,'b'),403);
  fails(() => tx(() => api.invite(id,'a')),409);
  fails(() => tx(() => api.remove(id,'a',view.members[1].id)),409);
  fails(() => tx(() => api.create('a',{ demo:'true' })),400);
  fails(() => tx(() => api.create('a',{ name:'   ' })),400);
});

test('單次邀請有效一天，僅群主可管理，重複入群不耗碼，撤銷與過期後不可核銷',t => {
  const { api,tx,id,one,run } = group(t);
  const start = one('SELECT unixepoch() AS stamp').stamp;
  const ticket = tx(() => api.invite(id,'a'));
  assert.ok(ticket.expiresAt >= start+86400 && ticket.expiresAt <= one('SELECT unixepoch() AS n').n+86400);
  assert.notEqual(one('SELECT token_hash FROM group_invites').token_hash,ticket.code);
  assert.deepEqual(api.view(id,'a').invites,[{id:ticket.id,expiresAt:ticket.expiresAt}]);
  fails(() => tx(() => api.join('a',ticket.code)),409);
  assert.deepEqual(tx(() => api.join('b',ticket.code)),{ id });
  fails(() => tx(() => api.join('c',ticket.code)),400);
  fails(() => tx(() => api.invite(id,'b')),403);
  const ticket2 = tx(() => api.invite(id,'a'));
  assert.deepEqual(api.view(id,'b').invites,[]);
  fails(() => tx(() => api.revoke(id,'b',ticket2.id)),403);
  const secondGroup = tx(() => api.create('a',{ name:'另一群' }));
  fails(() => tx(() => api.revoke(secondGroup.id,'a',ticket2.id)),404);
  tx(() => api.revoke(id,'a',ticket2.id));
  fails(() => tx(() => api.join('c',ticket2.code)),400);
  const expired = '已過期的模擬邀請';
  run("INSERT INTO group_invites(id,token_hash,group_id,expires_at) VALUES ('舊邀請',?,?,unixepoch())",
    createHash('sha256').update(expired).digest('hex'),id);
  fails(() => tx(() => api.join('c',expired)),400);
  assert.deepEqual(api.view(id,'a').invites,[]);
  assert.equal(api.view(id,'b').group.count,2);
  assert.equal(api.groups('b').length,1);
});

test('只有群主能改配對模式，未結案期間禁止切換，停止接案立即釋出指派',t => {
  const { api,tx,id,add,assign,one,run } = group(t);
  add('b');
  fails(() => tx(() => api.setMode(id,'b','rotate')),403);
  fails(() => tx(() => api.setMode(id,'a','bad')),400);
  fails(() => tx(() => api.active(id,'b','false')),400);
  fails(() => tx(() => api.active(id,'c',true)),403);
  assign('a','b');
  fails(() => tx(() => api.setMode(id,'a','rotate')),409);
  tx(() => api.active(id,'b',false));
  assert.equal(one('SELECT status FROM assignments').status,'failed');
  assert.equal(api.view(id,'b').group.active,false);
  run("UPDATE requests SET status='unmatched'");
  tx(() => api.setMode(id,'a','rotate'));
  tx(() => api.active(id,'b',true));
  assert.equal(api.groups('b')[0].mode,'rotate');
  assert.equal(api.groups('b')[0].active,true);
});

test('買家須先處理未結案需求及待核對結果，離群後再受邀可保留分數，成員只看到自己的分數',t => {
  const { api,tx,id,add,assign,run } = group(t);
  add('b');
  assign('b','a');
  fails(() => tx(() => api.leave(id,'b')),409);
  run("UPDATE assignments SET status='delivered'");
  fails(() => tx(() => api.remove(id,'a','b')),409);
  run("UPDATE outcomes SET status='confirmed'");
  assert.equal(api.view(id,'b').group.points,1);
  const { members } = api.view(id,'a');
  assert.ok(members.every(m => !('points' in m) && !('email' in m)));
  assert.equal(members.find(m => m.id==='a').count,1);
  tx(() => api.leave(id,'b'));
  assert.deepEqual(api.groups('b'),[]);
  assert.equal(api.groups('a')[0].count,1);
  fails(() => api.view(id,'b'),403);
  add('b');
  const again = api.view(id,'b');
  assert.equal(again.group.points,1);
  assert.equal(again.group.active,true);
  assert.equal(again.members.at(-1).id,'b');
});

test('群主不可退出或被移除，移除接案人會釋出未完成的指派',t => {
  const { api,tx,id,add,assign,one } = group(t);
  add('b');
  add('c');
  fails(() => tx(() => api.leave(id,'a')),409);
  fails(() => tx(() => api.remove(id,'a','a')),409);
  fails(() => tx(() => api.remove(id,'b','c')),403);
  assign('a','b');
  tx(() => api.remove(id,'a','b'));
  assert.deepEqual(api.groups('b'),[]);
  assert.equal(one('SELECT status FROM assignments').status,'failed');
  assert.equal(one('SELECT status FROM requests').status,'open');
});
