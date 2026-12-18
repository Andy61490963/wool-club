import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localMailbox, resendSender } from '../lib/mail.js';

const info = { email: 'buyer@wool.test', token: 'a'.repeat(41) + '_-', expiresAt: 1800000900 };
const config = { WOOL_MAIL_FROM: 'mail@wool.test', WOOL_RESEND_KEY: 'fake', WOOL_PUBLIC_URL: 'https://wool.test/' };

test('本機信箱安全顯示收件人，清理時保留有效信件與無關檔案', t => {
  const root = mkdtempSync(join(tmpdir(), 'wool-mail-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, '測試信箱');
  const box = localMailbox(dir);
  box.send({ ...info, email: `<甲>&"'@wool.test` }, 'http://local.test');
  const hash = createHash('sha256').update(info.token).digest('hex');
  const filename = `reset-${info.expiresAt}-${hash}.html`;
  const html = readFileSync(join(dir, filename), 'utf8');
  assert.ok(html.includes('&lt;甲&gt;&amp;&quot;&#39;@wool.test'));
  assert.ok(!html.includes('<甲>'));
  assert.ok(html.includes(`href="http://local.test/#/reset-password/${info.token}"`));
  box.send({ ...info, token: 'b'.repeat(43) }, 'http://local.test');
  writeFileSync(join(dir, 'reset-備註.html'), '保留');
  assert.equal(readdirSync(dir).length, 3);
  box.cleanup(new Set([hash]));
  assert.deepEqual(readdirSync(dir).sort(), [filename, 'reset-備註.html']);
  box.cleanup(new Set());
  assert.deepEqual(readdirSync(dir), ['reset-備註.html']);
});

test('模擬 Resend 請求，兩種內文均使用設定的 HTTPS 網站與指定收件人', async () => {
  const calls = [];
  const send = resendSender(config, async (url, options) => {
    calls.push({ url, options });
    return { ok: true };
  });
  await send(info, 'http://local.test');
  assert.equal(calls.length, 1);
  const [{ url, options }] = calls;
  assert.equal(url, 'https://api.resend.com/emails');
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  assert.equal(options.headers.Authorization, 'Bearer fake');
  const mail = JSON.parse(options.body);
  assert.equal(mail.from, config.WOOL_MAIL_FROM);
  assert.deepEqual(mail.to, [info.email]);
  const link = 'https://wool.test/#/reset-password/' + info.token;
  assert.ok(mail.html.includes(`href="${link}"`));
  assert.ok(mail.text.split('\n').includes(link));
  assert.doesNotMatch(mail.text + mail.html, /local\.test/);
});

test('拒絕缺漏設定、非 HTTPS 根網址與格式錯誤的重設碼，對服務拒收回報失敗', async () => {
  let calls = 0;
  const refuse = async () => { calls++; return { ok: false, status: 422 }; };
  for (const [name, value] of [
    ['WOOL_MAIL_FROM', ''], ['WOOL_RESEND_KEY', ''], ['WOOL_PUBLIC_URL', ''],
    ['WOOL_PUBLIC_URL', 'http://wool.test'], ['WOOL_PUBLIC_URL', 'https://wool.test/path'],
    ['WOOL_PUBLIC_URL', 'https://wool.test/?q=1']
  ]) assert.throws(() => resendSender({ ...config, [name]: value }, refuse), /請設定/);
  const send = resendSender(config, refuse);
  await assert.rejects(send({ ...info, token: '過短' }), /重設碼格式/);
  assert.equal(calls, 0);
  await assert.rejects(send(info), /寄信服務未接受/);
  assert.equal(calls, 1);
});
