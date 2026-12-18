import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { market } from '../lib/market.js';
import { transaction } from '../lib/common.js';

function fixture(t, mode = 'points') {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(readFileSync(new URL('../lib/schema.sql', import.meta.url), 'utf8'));
  db.prepare("INSERT INTO groups(id,name,mode) VALUES ('g','測試群',?),('h','另一群','rotate')").run(mode);
  ['a', 'b', 'c', 'd', 'e'].forEach((uid, turn) => {
    db.prepare('INSERT INTO users(id,display_name) VALUES (?,?)').run(uid, '成員' + uid);
    db.prepare("INSERT INTO members(group_id,user_id,turn) VALUES ('g',?,?)").run(uid, turn);
    if (turn < 2) db.prepare("INSERT INTO members(group_id,user_id,turn) VALUES ('h',?,?)").run(uid, turn);
  });
  let time = 1700000000;
  const api = market(db, { now: () => time });
  const advance = seconds => { time += seconds; };
  const view = uid => api.view('g', uid);
  const step = fn => transaction(db, () => {
    api.tick('g');
    const result = fn?.();
    api.tick('g');
    return result;
  });
  const order = (buyer, key) => step(() => api.create('g', buyer, { price: 20, item: '日用品' + key }, key)).id;
  const task = uid => view(uid).tasks.find(row => row.status === 'assigned');
  const respond = (uid, action = 'deliver') => step(() => api.act('g', uid, task(uid).assignmentId, action));
  const settle = (buyer, id, outcome = 'confirmed') => step(() => api.settle('g', buyer, id, outcome));
  const points = uid => db.prepare("SELECT balance/100.0 AS points FROM balances WHERE group_id='g' AND user_id=?").get(uid).points;
  return { db, api, advance, view, step, order, task, respond, settle, points };
}

test('驗證商品欄位、移除分享參數，同一群組內限同一買家以相同內容重送', t => {
  const { api, step, view } = fixture(t);
  const data = { price: 20, item: ' 洗衣精 ', note: ' 補充包 ', url: 'https://shopee.tw/洗衣精-i.123.456?share=1#內容' };
  const send = (buyer, changes) => step(() => api.create('g', buyer, { ...data, ...changes }, '一'));
  const created = send('a');
  assert.deepEqual(send('a', { price: 20, item: '洗衣精' }), created);
  assert.equal(view('a').requests.length, 1);
  const request = view('a').requests[0];
  assert.deepEqual([request.item, request.note, request.url], ['洗衣精', '補充包', 'https://shopee.tw/洗衣精-i.123.456']);
  assert.throws(() => send('a', { note: '另一個規格' }), { status: 409 });
  assert.throws(() => send('b'), { status: 409 });
  const valid = api.create('h', 'b', { price: 20, item: '水', url: 'https://shopee.tw/product/123/456/' }, '一');
  assert.notEqual(valid.id, created.id);
  for (const changes of [
    { price: 20, item: ' ' }, { price: 20, item: '水'.repeat(101) }, { note: '水'.repeat(301) },
    { url: 'http://shopee.tw/product/1/2' }, { url: 'https://shopee.tw.example/product/1/2' },
    { url: 'https://shopee.tw/shop/1' }, { url: 'https://shopee.tw/product/1/2/3' }
  ]) assert.throws(() => send('a', changes), { status: 400 });
});

test('酷澎完整網址只保留規格與賣家編號，重送比對平台和選項', t => {
  const { api, step, view, task } = fixture(t);
  const send = (url, key = '一', platform = 'coupang') =>
    step(() => api.create('g', 'a', { platform, price: 20, item: '抽取式衛生紙', url }, key));
  const path = 'https://www.tw.coupang.com/products/衛生紙-205179940995074';
  const first = send(path + '?vendorItemId=789&rank=1&itemId=456#內容');
  const canonical = path + '?itemId=456&vendorItemId=789';
  assert.deepEqual(send(canonical), first);
  assert.equal(task('b').url, canonical);
  assert.equal(view('a').requests[0].platform, 'coupang');
  assert.throws(() => send(path + '?itemId=457&vendorItemId=789'), { status: 409 });
  const numeric = 'https://www.tw.coupang.com/products/599753750446083';
  send(numeric + '/?sourceType=search', '二');
  assert.equal(view('a').requests[0].url, numeric);
  const noUrl = send('', '三');
  assert.deepEqual(send(undefined, '三'), noUrl);
  assert.throws(() => send('', '三', 'shopee'), { status: 409 });
  assert.equal(view('a').requests.length, 3);
});

test('拒絕未支援的平台、平台與網址錯置、非台灣商品頁、短鏈與無效選項', t => {
  const { api, view } = fixture(t);
  const send = (platform, url) => api.create('g', 'a', { platform, price: 20, item: '洗髮精', url }, '一');
  for (const platform of [null, '', '其他', 1]) assert.throws(() => send(platform), { status: 400 });
  const product = 'https://www.tw.coupang.com/products/123';
  assert.throws(() => send('shopee', product), { status: 400 });
  for (const url of [
    'https://shopee.tw/product/1/2', 'https://www.coupang.com/vp/products/123',
    'https://www.tw.coupang.com/categories/123', 'https://link.tw.coupang.com/a/123',
    'https://www.tw.coupang.com.example/products/123', 'http://www.tw.coupang.com/products/123',
    'https://www.tw.coupang.com/products/衛生紙', product + '/456', product + '?itemId=abc',
    product + '?vendorItemId=1&vendorItemId=2'
  ]) assert.throws(() => send('coupang', url), { status: 400 });
  assert.deepEqual(view('a').requests, []);
});

test('同群兩平台共用貢獻值與保留輪次，各筆入帳、支出與沖回均註明原平台', t => {
  const { api, view, order, step, task, respond, settle, points } = fixture(t);
  const { id } = step(() => api.create('g', 'c', { platform: 'coupang', price: 20, item: '茶包' }, '一'));
  assert.equal(task('a').platform, 'coupang');
  respond('a');
  settle('c', id);
  assert.equal(points('c'), 1);
  const next = order('d', '二');
  assert.equal(task('c').platform, 'shopee');
  respond('c');
  assert.equal(points('c'), 1);
  settle('d', next);
  assert.equal(points('c'), 0);
  assert.equal(view('a').nextRule, 'reserved');
  settle('c', id, 'reversed');
  assert.deepEqual(view('c').events.map(e => [e.kind, e.platform]), [
    ['reverse', 'coupang'], ['spend', 'shopee'], ['earn', 'coupang']
  ]);
});

test('同秒依送出順序逐一指派，取消排隊或進行中需求都不耗用輪次', t => {
  const { api, view, order, task, respond, step } = fixture(t, 'rotate');
  const first = order('a', '一');
  const second = order('a', '二');
  const third = order('d', '三');
  assert.deepEqual(view('a').requests.map(r => [r.id, r.status]), [[second, 'queued'], [first, 'assigned']]);
  assert.equal(view('d').requests[0].providerId, null);
  assert.equal(task('b').id, first);
  step(() => api.cancel('g', 'a', second));
  step(() => api.cancel('g', 'a', first));
  step(() => api.cancel('g', 'a', first));
  assert.equal(view('b').tasks.length, 0);
  assert.equal(task('a').id, third);
  respond('a');
  assert.deepEqual(view('d').queue, ['b', 'c', 'e', 'a']);
  assert.throws(() => api.cancel('g', 'd', third), { status: 409 });
});

test('只顯示本人需求、本人任務及本人貢獻值，拒絕代為操作及跨群存取', t => {
  const { api, view, order, task, respond, settle } = fixture(t);
  const id = order('a', '一');
  const { assignmentId } = task('b');
  assert.deepEqual(view('c').tasks, []);
  assert.deepEqual(view('b').requests, []);
  assert.deepEqual(api.view('h', 'a').requests, []);
  assert.deepEqual(api.view('h', 'b').tasks, []);
  assert.throws(() => api.view('h', 'c'), { status: 404 });
  assert.throws(() => api.act('g', 'a', assignmentId, 'deliver'), { status: 404 });
  assert.throws(() => api.act('h', 'b', assignmentId, 'deliver'), { status: 404 });
  assert.throws(() => api.cancel('g', 'b', id), { status: 404 });
  assert.throws(() => settle('a', id), { status: 409 });
  respond('b');
  assert.throws(() => settle('b', id), { status: 404 });
  assert.throws(() => api.settle('h', 'a', id, 'confirmed'), { status: 404 });
  settle('a', id);
  assert.equal(view('a').events.length, 1);
  assert.deepEqual(view('b').events.map(e => e.delta), [-1]);
  assert.deepEqual(api.view('h', 'a').events, []);
});

test('逾時邊界與婉拒均改派，最多三位，遲到的交付不會蓋過下一筆', t => {
  const { api, advance, step, view, order, task, respond } = fixture(t);
  const id = order('a', '一');
  const later = order('a', '二');
  const first = task('b');
  assert.equal(first.expiresAt - first.createdAt, 120);
  advance(119);
  step();
  assert.equal(task('b').id, id);
  advance(1);
  assert.throws(() => api.act('g', 'b', first.assignmentId, 'deliver'), { status: 409 });
  step();
  assert.equal(task('c').id, id);
  assert.deepEqual(view('b').tasks, []);
  respond('c', 'decline');
  assert.equal(task('d').id, id);
  advance(120);
  step();
  assert.deepEqual(view('a').requests.map(r => r.status), ['assigned', 'unmatched']);
  assert.equal(task('b').id, later);
  assert.throws(() => api.act('g', 'b', first.assignmentId, 'deliver'), { status: 409 });
  assert.deepEqual(view('a').queue, ['b', 'c', 'd', 'e']);
});

test('暫停接案不影響購買，已離群不能查看，無合格人選時結為未配對', t => {
  const { db, api, order, step, view, task } = fixture(t);
  db.exec("UPDATE members SET active=0 WHERE group_id='g' AND user_id IN ('a','e')");
  const id = order('a', '一');
  assert.equal(task('b').id, id);
  step(() => db.exec("UPDATE members SET active=0 WHERE group_id='g' AND user_id='b'"));
  assert.equal(task('c').id, id);
  step(() => db.exec("UPDATE members SET joined=0 WHERE group_id='g' AND user_id IN ('c','d')"));
  assert.throws(() => api.view('g', 'c'), { status: 404 });
  assert.deepEqual(view('a').queue, []);
  assert.equal(view('a').requests[0].status, 'unmatched');
});

test('價值配對、每三次保留輪值、已使用的入帳沖回及重送均與帳本相符', t => {
  const { api, view, order, task, respond, settle, points } = fixture(t);
  const first = order('c', '一');
  respond('a');
  settle('c', first);
  settle('c', first);
  assert.deepEqual(view('d').queue, ['b', 'c', 'e', 'a']);
  const second = order('d', '二');
  const { assignmentId } = task('c');
  respond('c');
  api.act('g', 'c', assignmentId, 'deliver');
  settle('d', second);
  settle('c', first, 'reversed');
  settle('c', first, 'reversed');
  assert.equal(points('c'), -1);
  assert.deepEqual(view('c').events.map(e => [e.kind, e.delta]), [['reverse', -1], ['spend', -1], ['earn', 1]]);
  assert.equal(view('b').nextRule, 'reserved');
  const third = order('b', '三');
  assert.equal(task('d').rule, 'reserved');
  respond('d');
  settle('b', third);
  assert.equal(points('d'), 0);
  assert.equal(points('b'), 1);
  assert.equal(view('a').nextRule, 'points');
  assert.deepEqual(view('a').queue, ['b', 'e', 'c', 'd']);
});

test('訂單沿用交付當下的規則，未核准與歸因不明不給分，不可重複改判', t => {
  const { db, order, respond, settle, points } = fixture(t);
  const first = order('a', '一');
  respond('b');
  db.exec("UPDATE groups SET mode='rotate' WHERE id='g'");
  settle('a', first);
  assert.equal(points('a'), 1);
  for (const [outcome, provider] of [['confirmed', 'c'], ['unknown', 'd'], ['rejected', 'e']]) {
    const id = order('a', outcome);
    respond(provider);
    settle('a', id, outcome);
    assert.equal(points('a'), 1);
    if (outcome !== 'confirmed') assert.throws(() => settle('a', id), { status: 409 });
  }
});

test('示範推薦者自動交付，示範買家自動核准，連續自動派單只處理現有需求', t => {
  const { api, db, step, view, order, task, respond, settle, points } = fixture(t);
  db.exec("UPDATE groups SET demo=1 WHERE id='g'; UPDATE users SET bot=1 WHERE id<>'a'");
  const id = order('a', '一');
  assert.equal(view('a').requests[0].outcome, 'pending');
  settle('a', id);
  const fromBot = order('b', '二');
  assert.equal(task('a').id, fromBot);
  respond('a');
  assert.equal(view('a').tasks[0].outcome, 'confirmed');
  assert.equal(points('a'), 0);
  assert.equal(points('b'), 0);
  step(() => {
    db.exec("UPDATE members SET active=0 WHERE group_id='g' AND user_id='a'");
    for (let i = 0; i < 12; i++) api.create('g', 'c', { price: 20, item: '米' }, String(i));
  });
  step();
  assert.equal(view('c').requests.length, 12);
  assert.ok(view('c').requests.every(r => r.outcome === 'confirmed'));
  assert.equal(points('c'), 12);
});

test('足額取最接近者，皆不足取最高者，同分依等待次序，已保留的額度不能重用', t => {
  const { api, db, step, view, respond, settle, points } = fixture(t);
  // 先用真實核准流程建立四位候選人，再讓第五位可接案。
  const buy = (user,price,key) => step(()=>api.create('g',user,{item:'模擬商品',price},key)).id;
  db.exec("UPDATE members SET active=0 WHERE group_id='g' AND user_id<>'e'");
  for(const [user,price] of [['a',8000],['b',1000],['c',12000],['d',1000]]) {
    const id=buy(user,price,user);
    respond('e');
    settle(user,id);
  }
  assert.deepEqual(['a','b','c','d','e'].map(points),[400,50,600,50,-1100]);
  db.exec("UPDATE members SET active=1 WHERE group_id='g'");
  for(const [price,expected] of [[10000,'c'],[7000,'a'],[800,'b'],[12000,'c'],[15000,'c']]){
    const id=buy('e',price,String(price));
    assert.equal(view('e').requests[0].providerId,expected);
    step(()=>api.cancel('g','e',id));
  }
  const pending=buy('e',8000,'保留');
  respond('a');
  assert.equal(points('a'),400);
  assert.equal(db.prepare("SELECT held FROM balances WHERE group_id='g' AND user_id='a'").get().held,40000);
  const third=buy('e',200,'保留輪值');
  respond('b');
  settle('e',third,'unknown');
  const repeat=buy('e',8000,'再次');
  assert.equal(view('e').requests[0].providerId,'c');
  step(()=>api.cancel('g','e',repeat));
  settle('e',pending,'rejected');
  buy('e',8000,'已釋放');
  assert.equal(view('e').requests[0].providerId,'a');
});

test('商品價和核准實付額分開計算，退貨原額沖回兩端，重送不重複記帳', t => {
  const { api, db, step, view, respond, settle, points } = fixture(t);
  const send = price=>step(()=>api.create('g','a',{item:'日用品',price,estimate:999},'商品'));
  for(const price of [undefined,null,false,'10',0,-1,1.5,10000001,Infinity])
    assert.throws(()=>send(price),{status:400});
  const {id}=send(501);
  assert.equal(view('a').requests[0].estimate,25.05);
  assert.throws(()=>send(500),{status:409});
  respond('b');
  assert.deepEqual([points('a'),points('b')],[0,0]);
  const confirm=paid=>step(()=>api.settle('g','a',id,'confirmed',paid));
  for (const paid of [null,0,-1,502,1.5,'1']) assert.throws(()=>confirm(paid),{status:400});
  confirm(399);
  confirm(399);
  assert.throws(()=>confirm(398),{status:409});
  assert.equal(view('b').tasks[0].commission,19.95);
  assert.deepEqual([points('a'),points('b')],[19.95,-19.95]);
  assert.throws(()=>db.exec("UPDATE outcomes SET paid=345 WHERE status='confirmed'"));
  assert.throws(()=>db.exec('UPDATE requests SET price=1000'));
  settle('a',id,'reversed');
  settle('a',id,'reversed');
  assert.deepEqual([points('a'),points('b')],[0,0]);
  assert.deepEqual(view('b').events.map(e=>[e.kind,e.delta]),[['restore',19.95],['spend',-19.95]]);
  assert.deepEqual(view('a').events.map(e=>e.delta),[-19.95,19.95]);
  assert.equal(db.prepare('SELECT count(*) AS n FROM settlements').get().n,2);
});
