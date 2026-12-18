import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:http';
import { createSite } from '../server.js';

const origin = 'https://wool.example';
const claims = {
  sub: 'member-123', email: 'ann@team.example', email_verified: true,
  hd: 'team.example', name: '小安'
};
const password = 'mock-member-75';

// 模擬代理伺服器後方的 HTTP 連線。只連本機隨機埠，不跟隨重新導向或呼叫 Google。
async function fixture(t) {
  const checks = [];
  const google = {
    origin,
    authorize({ state, nonce, challenge }) {
      return 'https://identity.example/authorize?' + new URLSearchParams({ state, nonce, challenge });
    },
    async verify({ code, verifier, nonce }) {
      checks.push({ code, verifier, nonce });
      return code === 'other' ? { ...claims, sub: 'other', email: 'other@team.example' } : claims;
    }
  };
  const server = createSite({ dbPath: ':memory:', secure: true, google });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));

  const jar = new Map();
  async function send(path, body) {
    const headers = { Host: 'wool.example' };
    if (jar.size) headers.Cookie = [...jar].map(([name, value]) => name + '=' + value).join('; ');
    if (body !== undefined) Object.assign(headers, { Origin: origin, 'Content-Type': 'application/json' });
    const req = request({
      hostname: '127.0.0.1', port: server.address().port, path, headers,
      method: body === undefined ? 'GET' : 'POST'
    });
    const response = once(req, 'response');
    req.end(JSON.stringify(body));
    const [res] = await response;
    let text = '';
    res.setEncoding('utf8');
    for await (const chunk of res) text += chunk;
    // 同一個回應可能同時清除授權流程的 Cookie 並設定會員登入的 Cookie。
    const cookies = res.headers['set-cookie'] || [];
    for (const line of cookies) {
      const pair = line.split(';')[0];
      const name = pair.slice(0, pair.indexOf('='));
      const value = pair.slice(pair.indexOf('=') + 1);
      if (!value || /;\s*Max-Age=0\b/i.test(line)) jar.delete(name);
      else jar.set(name, value);
    }
    return { status: res.statusCode, location: res.headers.location, cookies, text };
  }
  async function api(path, body) {
    const response = await send('/api/' + path, body);
    assert.ok(response.status >= 200 && response.status < 300, path + ' 應成功');
    return JSON.parse(response.text);
  }
  async function start(link = false) {
    const response = await send('/auth/google/start' + (link ? '?link=1' : ''));
    assert.equal(response.status, 302);
    const destination = new URL(response.location);
    assert.equal(destination.origin, 'https://identity.example');
    const flow = Object.fromEntries(destination.searchParams);
    for (const param of ['state', 'nonce', 'challenge']) {
      assert.ok(flow[param] && flow[param] !== 'undefined', '缺少 ' + param);
    }
    secureCookie(response.cookies.find(line => !line.startsWith('wool_session=')));
    return flow;
  }
  async function callback(params, expectedHash) {
    const result = await send('/auth/google/callback?' + new URLSearchParams(params));
    assert.equal(result.status, 302);
    assert.equal(new URL(result.location, origin).href, origin + '/' + expectedHash);
    return result.cookies;
  }
  return { api, start, callback, checks };
}

function secureCookie(line) {
  assert.ok(line, '缺少授權或登入 Cookie');
  assert.ok(/;\s*HttpOnly\b/i.test(line));
  assert.ok(/;\s*Secure\b/i.test(line));
  assert.ok(/;\s*SameSite=Lax\b/i.test(line));
}

test('Google 登入沿用本次授權的驗證資訊，建立會員後相同回呼不能再次登入', async t => {
  const { api, start, callback, checks } = await fixture(t);
  const guest = await api('me');
  assert.equal(guest.user, null);
  assert.equal(guest.googleEnabled, true);
  const { state, nonce, challenge } = await start();
  const params = { state, code: 'first' };
  const cookies = await callback(params, '#/');
  secureCookie(cookies.find(line => line.startsWith('wool_session=')));
  assert.equal(checks.length, 1);
  assert.equal(checks[0].code, params.code);
  assert.equal(checks[0].nonce, nonce);
  assert.equal(createHash('sha256').update(checks[0].verifier).digest('base64url'), challenge);
  const profile = await api('me');
  assert.equal(profile.user.email, claims.email);
  assert.equal(profile.googleEnabled, true);
  assert.equal(profile.googleLinked, true);
  await api('logout', {});
  await callback(params, '#/google/error/expired');
  assert.equal(checks.length, 1);
  assert.equal((await api('me')).user, null);
});

test('授權狀態不符或使用者取消時不進行 Google 驗證，也不建立登入狀態', async t => {
  const { api, start, callback, checks } = await fixture(t);
  const first = await start();
  await callback({ state: first.state + 'x', code: 'first' }, '#/google/error/expired');
  const second = await start();
  assert.notEqual(second.state, first.state);
  await callback({ state: second.state, error: 'access_denied' }, '#/google/error/cancelled');
  assert.equal(checks.length, 0);
  assert.equal((await api('me')).user, null);
});

test('已註冊的信箱必須先登入再連結 Google，之後兩種登入方式保留同一會員和群組', async t => {
  const { api, start, callback } = await fixture(t);
  const original = await api('register', { name: '原本的暱稱', email: claims.email, password });
  assert.equal(original.googleEnabled, true);
  assert.equal(original.googleLinked, false);
  const group = await api('groups', { name: '原有群組' });
  await api('logout', {});
  await callback({ state: (await start()).state, code: 'existing' }, '#/google/error/existing');
  assert.equal((await api('me')).user, null);

  const login = () => api('login', { email: claims.email, password });
  const signedIn = await login();
  assert.equal(signedIn.googleEnabled, true);
  assert.equal(signedIn.googleLinked, false);
  await callback({ state: (await start(true)).state, code: 'other' }, '#/google/error/mismatch');
  const unchanged = await api('me');
  assert.deepEqual(unchanged.user, original.user);
  assert.equal(unchanged.googleLinked, false);

  await callback({ state: (await start(true)).state, code: 'link' }, '#/google/linked');
  assert.equal((await api('me')).googleLinked, true);
  await api('logout', {});
  await callback({ state: (await start()).state, code: 'subsequent' }, '#/');
  const linked = await api('me');
  assert.deepEqual(linked.user, original.user);
  assert.deepEqual(linked.groups.map(g => g.id), [group.id]);
  assert.equal(linked.googleLinked, true);
  await api('logout', {});
  assert.equal((await login()).googleLinked, true);
});
