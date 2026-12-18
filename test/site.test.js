import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSite } from '../server.js';

// 每個測試跑一個獨立網站，所有操作都走實際 HTTP 路由。
async function start(t, { persistent = false } = {}) {
  const dir = persistent && await mkdtemp(join(tmpdir(), 'wool-test-'));
  const dbPath = dir ? join(dir, 'test.sqlite') : ':memory:';
  let server, origin;
  const close = () => new Promise(resolve => server.close(resolve));
  async function boot() {
    server = createSite({ dbPath, secure: false, mailMode:'local' });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = 'http://127.0.0.1:' + server.address().port;
  }
  t.after(async () => {
    if (server?.listening) await close();
    if (dir) {
      for (const ext of ['', '-shm', '-wal']) await rm(dbPath + ext, { force: true });
      await rmdir(join(dir,'mail'));
      await rmdir(dir);
    }
  });
  await boot();

  function browser() {
    let cookie = '';
    async function send(path, body, key) {
      const method = body === undefined ? 'GET' : 'POST';
      const headers = { Origin: origin };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      if (cookie) headers.Cookie = cookie;
      if (key) headers['Idempotency-Key'] = key;
      const response = await fetch(origin + '/api' + path, {
        method, headers, body: JSON.stringify(body)
      });
      const next = response.headers.get('set-cookie');
      if (next) cookie = next.split(';')[0];
      const result = response.status === 204 ? {} : await response.json();
      if (!response.ok) {
        assert.equal(typeof result.error, 'string', '錯誤回應應包含錯誤說明');
        throw Object.assign(new Error(method + ' ' + path + '　' + result.error), {
          status: response.status
        });
      }
      return result;
    }
    return {
      get: path => send(path),
      post: (path, body = {}, key) => send(path, body, key),
      register: (name, account) => send('/register', {
        name, email: account + '@example.com', password: 'mock-member-75'
      })
    };
  }

  return { browser, restart: async () => { await close(); await boot(); } };
}

// 拒絕操作必須是可預期的客戶端錯誤，不能以伺服器當機代替權限檢核。
function refused(promise) {
  return assert.rejects(promise, err => err.status >= 400 && err.status < 500);
}

test('註冊、登出、重新登入後仍看得到群組與需求，其他瀏覽器不會一併登入', async t => {
  const { browser } = await start(t);
  const member = browser();
  assert.equal((await member.get('/me')).user, null);
  const { user } = await member.register('小安', 'ann');
  const { id } = await member.post('/groups', { name: '日用品互助社', mode: 'points', demo: false });
  const group = '/groups/' + id;
  await member.post(group + '/requests', { price: 20, item: '洗衣精' }, 'request-one');
  assert.equal((await browser().get('/me')).user, null);
  await member.post('/logout');
  assert.equal((await member.get('/me')).user, null);
  await refused(member.get(group));
  const again = await member.post('/login', { email: 'ann@example.com', password: 'mock-member-75' });
  assert.equal(again.user.id, user.id);
  assert.deepEqual(again.groups.map(g => g.id), [id]);
  const view = await member.get(group);
  assert.equal(view.requests[0].item, '洗衣精');
  assert.equal(view.requests[0].status, 'unmatched');
  assert.equal(view.group.points, 0);
});

test('單次邀請只核銷一次，改派後舊推薦者不能交付，排隊中的需求可由買家取消', async t => {
  const { browser } = await start(t);
  const host = browser(), first = browser(), second = browser();
  await host.register('阿哲', 'host');
  await first.register('小晴', 'first');
  await second.register('凱文', 'second');
  const { id } = await host.post('/groups', { name: '咖啡同好會', mode: 'rotate', demo: false });
  const group = '/groups/' + id;
  const invite = async () => (await host.post(group + '/invites')).code;
  const code = await invite();
  const candidates = [first, second];
  const results = await Promise.allSettled(candidates.map(u => u.post('/join', { code })));
  const winner = results.findIndex(r => r.status === 'fulfilled');
  assert.notEqual(winner, -1);
  assert.equal(results[winner].value.id, id);
  assert.ok(results[1 - winner].reason?.status >= 400 && results[1 - winner].reason.status < 500);
  const initial = candidates[winner], replacement = candidates[1 - winner];
  await refused(replacement.get(group));
  await refused(initial.post(group + '/invites'));
  await replacement.post('/join', { code: await invite() });
  assert.equal((await host.get(group)).members.length, 3);

  const { id: one } = await host.post(group + '/requests', { price: 20, item: '濾紙' }, 'paper');
  const { id: two } = await host.post(group + '/requests', { price: 20, item: '濾杯' }, 'dripper');
  const tasks = (await initial.get(group)).tasks;
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].id, one);
  assert.equal((await host.get(group)).requests.find(r => r.id === two).status, 'queued');
  const cancel = group + '/requests/' + two + '/cancel';
  await refused(initial.post(cancel));
  await host.post(cancel);
  assert.equal((await host.get(group)).requests.find(r => r.id === two).status, 'cancelled');

  const firstTask = group + '/tasks/' + tasks[0].assignmentId;
  await initial.post(firstTask + '/decline');
  await refused(initial.post(firstTask + '/deliver'));
  assert.equal((await initial.get(group)).tasks.length, 0);
  const [next] = (await replacement.get(group)).tasks;
  assert.equal(next.id, one);
  assert.notEqual(next.assignmentId, tasks[0].assignmentId);
  await replacement.post(group + '/tasks/' + next.assignmentId + '/deliver');
  await host.post(group + '/requests/' + one + '/outcome', { outcome: 'confirmed' });
  assert.equal((await host.get(group)).group.points, 0);
});

test('三人貢獻值配對會跳過本人、隔離購物資料、抵擋重送，花掉的貢獻值退貨時只沖回一次', async t => {
  const { browser } = await start(t);
  const a = browser(), b = browser(), c = browser();
  const { user: alice } = await a.register('阿哲', 'a');
  const { user: bob } = await b.register('小晴', 'b');
  const { user: carol } = await c.register('小安', 'c');
  const { id } = await a.post('/groups', { name: '生活好物', mode: 'points', demo: false });
  const group = '/groups/' + id;
  for (const member of [b, c]) {
    const { code } = await a.post(group + '/invites');
    await member.post('/join', { code });
  }
  const submit = () => c.post(group + '/requests', {
    price: 20, item: '浴巾', note: '深藍色', url: 'https://shopee.tw/product/123/456'
  }, 'towel');
  const [one, duplicate] = await Promise.all([submit(), submit()]);
  assert.equal(duplicate.id, one.id);
  await refused(c.post(group + '/requests', { price: 20, item: '其他品項' }, 'towel'));
  assert.equal((await c.get(group)).requests.length, 1);
  const [task] = (await a.get(group)).tasks;
  assert.equal(task.buyerId, carol.id);
  assert.equal(task.providerId, alice.id);
  assert.equal(task.note, '深藍色');
  const unassigned = await b.get(group);
  assert.deepEqual(unassigned.tasks, []);
  assert.deepEqual(unassigned.requests, []);
  assert.ok(unassigned.members.every(m => !('email' in m) && !('points' in m)));
  const deliver = group + '/tasks/' + task.assignmentId + '/deliver';
  await refused(b.post(deliver));
  await a.post(deliver);
  const settle = group + '/requests/' + one.id + '/outcome';
  await refused(a.post(settle, { outcome: 'confirmed' }));
  const confirm = () => c.post(settle, { outcome: 'confirmed' });
  await Promise.all([confirm(), confirm()]);
  const credited = await c.get(group);
  assert.equal(credited.group.points, 1);
  assert.deepEqual(credited.events.map(e => e.delta), [1]);

  // 依輪序應先輪到小晴，但小安剛取得優先分。
  await a.post(group + '/requests', { price: 20, item: '衛生紙' }, 'tissue');
  const [priority] = (await c.get(group)).tasks;
  assert.equal(priority.providerId, carol.id);
  assert.equal(priority.rule, 'points');
  await c.post(group + '/tasks/' + priority.assignmentId + '/deliver');
  assert.equal((await c.get(group)).group.points, 1);
  assert.equal((await c.get(group)).group.held, 1);
  await a.post(group + '/requests/' + priority.id + '/outcome', { outcome: 'confirmed' });
  assert.equal((await a.get(group)).group.points, 0);
  assert.equal((await c.get(group)).group.points, 0);

  // 第三次交付保留輪值，不受貢獻值影響。
  await c.post(group + '/requests', { price: 20, item: '咖啡豆' }, 'coffee');
  const [reserved] = (await b.get(group)).tasks;
  assert.equal(reserved.providerId, bob.id);
  assert.equal(reserved.rule, 'reserved');
  await b.post(group + '/tasks/' + reserved.assignmentId + '/deliver');
  await c.post(group + '/requests/' + reserved.id + '/outcome', { outcome: 'unknown' });
  const refund = () => c.post(settle, { outcome: 'reversed' });
  await Promise.all([refund(), refund()]);
  const refunded = await c.get(group);
  assert.equal(refunded.group.points, -1);
  assert.deepEqual(refunded.events.map(e => e.kind).sort(), ['earn', 'reverse', 'spend']);
  assert.equal(refunded.requests.find(r => r.id === one.id).outcome, 'reversed');
});

test('私人示範群可單人試買與接單，模擬連結留在站內，不影響同帳號的真人群', async t => {
  const { browser } = await start(t);
  const member = browser();
  const { user } = await member.register('小麥茶', 'tea');
  const demo = '/groups/' + (await member.post('/groups', { demo: true })).id;
  const real = '/groups/' + (await member.post('/groups', { name: '朋友群', demo: false })).id;
  const friend = browser();
  await friend.register('阿澤', 'friend');
  const { code } = await member.post(real + '/invites');
  await friend.post('/join', { code });
  await refused(friend.get(demo));
  await refused(friend.post(demo + '/sample'));
  await refused(member.post(demo + '/invites'));
  await refused(member.post(real + '/sample'));
  await member.post(demo + '/requests', { price: 20, item: '咖啡豆' }, 'sample-purchase');
  const { members, requests: [purchase] } = await member.get(demo);
  assert.ok(members.some(m => m.bot && m.id === purchase.providerId));
  assert.equal(purchase.status, 'delivered');
  assert.equal(purchase.outcome, 'pending');
  assert.match(purchase.link, /^#\//);
  await member.post(demo + '/requests/' + purchase.id + '/outcome', { outcome: 'confirmed' });
  assert.equal((await member.get(demo)).group.points, 1);
  await member.post(demo + '/sample', { price: 20 }, 'sample-task');
  const [task] = (await member.get(demo)).tasks;
  assert.equal(task.providerId, user.id);
  assert.equal(task.status, 'assigned');
  await member.post(demo + '/tasks/' + task.assignmentId + '/deliver');
  const finished = await member.get(demo);
  assert.equal(finished.tasks[0].outcome, 'confirmed');
  assert.equal(finished.group.points, 0);
  const untouched = await member.get(real);
  assert.equal(untouched.group.points, 0);
  assert.deepEqual(untouched.events, []);
  assert.deepEqual(untouched.requests, []);
  assert.deepEqual(untouched.tasks, []);
});

test('同群的蝦皮與台灣酷澎可互用貢獻值，需求、任務及貢獻值明細各保留原平台，重送不重複派單', async t => {
  const { browser } = await start(t);
  const member = browser();
  await member.register('小荷', 'lotus');
  // 各用一個新群組驗證兩個方向，讓第二次交付固定是價值配對場次。
  for (const [buy, recommend] of [['shopee', 'coupang'], ['coupang', 'shopee']]) {
    const { id } = await member.post('/groups', { demo: true, mode: 'points', name: '跨站測試群' + buy });
    const group = '/groups/' + id;
    const purchase = await member.post(group + '/requests', { price: 20, item: '廚房紙巾', platform: buy }, 'purchase');
    await refused(member.post(group + '/requests', { price: 20, item: '廚房紙巾', platform: recommend }, 'purchase'));
    const settle = group + '/requests/' + purchase.id + '/outcome';
    await member.post(settle, { outcome: 'confirmed' });
    const credited = await member.get(group);
    assert.equal(credited.requests[0].platform, buy);
    assert.equal(credited.group.points, 1);

    const sample = () => member.post(group + '/sample', { price: 20, platform: recommend }, 'same-task');
    const [first, retry] = await Promise.all([sample(), sample()]);
    assert.ok(first.id);
    assert.equal(retry.id, first.id);
    await refused(member.post(group + '/sample', { platform: buy }, 'same-task'));
    const { tasks } = await member.get(group);
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].id, first.id);
    assert.equal(tasks[0].platform, recommend);
    assert.equal(tasks[0].rule, 'points');
    await member.post(group + '/tasks/' + tasks[0].assignmentId + '/deliver');
    const spent = await member.get(group);
    assert.equal(spent.group.points, 0);
    assert.deepEqual(spent.events.map(e => [e.id, e.platform, e.kind, e.delta]), [
      [first.id, recommend, 'spend', -1], [purchase.id, buy, 'earn', 1]
    ]);
    await member.post(settle, { outcome: 'reversed' });
    const refunded = await member.get(group);
    assert.equal(refunded.group.points, -1);
    assert.equal(refunded.events.find(e => e.kind === 'reverse').platform, buy);
  }
});

test('檔案型 SQLite 在服務重啟後保留兩位會員的登入狀態、需求、交付與點數紀錄', async t => {
  const { browser, restart } = await start(t, { persistent: true });
  const buyer = browser(), provider = browser();
  const { user: original } = await buyer.register('阿林', 'buyer');
  await provider.register('阿寧', 'provider');
  const { id } = await buyer.post('/groups', { name: '重啟測試群', mode: 'points' });
  const group = '/groups/' + id;
  const { code } = await buyer.post(group + '/invites');
  await provider.post('/join', { code });
  const { id: requestId } = await buyer.post(group + '/requests', { price: 20, item: '海苔' }, 'seaweed');
  const [task] = (await provider.get(group)).tasks;
  await provider.post(group + '/tasks/' + task.assignmentId + '/deliver');
  const confirm = () => buyer.post(group + '/requests/' + requestId + '/outcome', { outcome: 'confirmed' });
  await confirm();
  const before = await buyer.get(group);
  assert.equal(before.group.points, 1);

  // 關閉原本的服務與資料庫連線，重新開啟同一檔案，瀏覽器保留各自的登入資訊。
  await restart();
  const profile = await buyer.get('/me');
  assert.equal(profile.user.id, original.id);
  assert.deepEqual(profile.groups.map(g => g.id), [id]);
  const restored = await buyer.get(group);
  assert.deepEqual(restored.requests, before.requests);
  assert.deepEqual(restored.events, before.events);
  assert.equal(restored.group.points, 1);
  const [delivered] = (await provider.get(group)).tasks;
  assert.equal(delivered.id, requestId);
  assert.equal(delivered.status, 'delivered');
  assert.equal(delivered.outcome, 'confirmed');
  await confirm();
  assert.deepEqual((await buyer.get(group)).events, before.events);
});
