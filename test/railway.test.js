import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSite, runtimeOptions } from '../server.js';
import { authPage } from '../public/views.js';

test('雲端未啟用寄信時說明原因，啟用後可填信箱申請重設', () => {
  const disabled = authPage('forgot', '', 'disabled');
  assert.match(disabled, /尚未啟用寄信服務/);
  assert.doesNotMatch(disabled, /<form/);
  assert.match(authPage('forgot', '', 'email'), /寄送重設連結/);
  assert.match(authPage('forgot', '', 'local'), /建立重設信/);
});

const deployment = { RAILWAY_DEPLOYMENT_ID:'test' };

test('隱私權頁面只顯示部署者設定的有效聯絡信箱', async () => {
  for (const address of ['help@example.org', '', '<i>help</i>@example.org']) {
    const server = createSite({ dbPath:':memory:', supportEmail:address });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    try {
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/privacy');
      const html = await response.text();
      assert.equal(response.status,200);
      if (address === 'help@example.org') assert.ok(html.includes('href="mailto:help@example.org"'));
      else {
        assert.ok(html.includes('網站管理員'));
        assert.doesNotMatch(html,/mailto:|<i>help/);
      }
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  }
});

test('本機預設只接受回送連線，Railway 缺少持久磁碟時拒絕啟動', () => {
  assert.deepEqual(runtimeOptions({}), { host:'127.0.0.1' });
  assert.deepEqual(runtimeOptions({ HOST:'::1' }), { host:'::1' });
  for (const path of [undefined, '', 'relative', import.meta.filename]) {
    assert.throws(() => runtimeOptions({ ...deployment, RAILWAY_VOLUME_MOUNT_PATH:path }), /持久磁碟/);
  }
});

test('Railway 掛載磁碟可持續登入，限 HTTPS 來源並停用本機重設信箱', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wool-volume-'));
  const options = runtimeOptions({ ...deployment, RAILWAY_VOLUME_MOUNT_PATH:dir });
  assert.equal(options.host, '0.0.0.0');
  assert.equal(options.dbPath, join(dir,'wool.sqlite'));
  t.after(() => rm(dir, { recursive:true, force:true }));
  const account = { name:'小林', email:'lin@example.com', password:'demo-password-99' };
  for (const action of ['register','login']) {
    const server = createSite({ ...options, mailMode:'local' });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const host = '127.0.0.1:' + server.address().port;
      const url = 'http://' + host;
      const health = await fetch(url + '/healthz');
      assert.equal(health.status, 200);
      assert.deepEqual(await health.json(), { ok:true });
      assert.deepEqual(await (await fetch(url + '/api/recovery-mode')).json(), { mode:'disabled' });
      const send = origin => fetch(url + '/api/' + action, {
        method:'POST', headers:{ origin,'Content-Type':'application/json' },
        body:JSON.stringify(account)
      });
      assert.equal((await send(url)).status, 403);
      const response = await send('https://' + host);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('set-cookie'), /; Secure\b/);
      assert.equal((await response.json()).user.email, account.email);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  }
});
