import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { once } from 'node:events';
import { createSite } from '../server.js';
import { appsScriptMailer } from '../lib/mail.js';

const config = {
  WOOL_PUBLIC_URL: 'https://wool.example',
  WOOL_APPS_SCRIPT_URL: 'https://script.google.com/macros/s/' + 'A'.repeat(60) + '/exec'
};
const info = {
  email: 'buyer@wool.test', token: 't'.repeat(43), expiresAt: Math.floor(Date.now() / 1000) + 900
};
const response = (ok, status = 200) => new Response(JSON.stringify({ ok }), { status });

test('重設申請、一次性領信及腳本範本可協作，重設權杖不出現在申請回應', async t => {
  const script = readFileSync(new URL('../mail/重設信.gs',import.meta.url),'utf8');
  const inbox = [];
  let base;
  const mailer = appsScriptMailer(config,async (_,options) => {
    // 以本機回送請求模擬 Apps Script 同步的 UrlFetchApp。
    const claim = () => fetch(base+'/api/mail/claim',{method:'POST',body:options.body,headers:options.headers});
    const receipt = await claim();
    const content = await receipt.text();
    assert.equal(receipt.status,200);
    assert.equal((await claim()).status,404);
    const handler = runInNewContext(script+'\ndoPost',{
      Utilities:{formatDate:()=> '測試時間'},
      UrlFetchApp:{fetch:(url,init) => {
        assert.ok(url.endsWith('/api/mail/claim'));
        assert.ok(init.payload===options.body && init.followRedirects===false);
        return {getResponseCode:()=>200,getContentText:()=>content};
      }},
      ContentService:{MimeType:{JSON:'json'},createTextOutput:text=>({setMimeType:()=>text})},
      MailApp:{sendEmail:letter=>inbox.push(letter)}
    });
    return new Response(handler({postData:{contents:options.body}}));
  });
  const server = createSite({dbPath:':memory:', mailMode:'apps-script', scriptMailer:mailer});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  base = 'http://127.0.0.1:'+server.address().port;
  const post = async (route,body) => {
    const res = await fetch(base+'/api/'+route,{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
    });
    assert.equal(res.status,200);
    return res.json();
  };
  await post('register',{name:'郵件測試',email:info.email,password:'test-user-password'});
  assert.deepEqual(await post('forgot-password',{email:info.email}),{ok:true});
  await t.waitFor(()=>assert.equal(inbox.length,1),{timeout:3000});
  assert.equal(inbox[0].to,info.email);
  const token = inbox[0].body.match(/#\/reset-password\/([\w-]{43})/)?.[1];
  assert.ok(token && inbox[0].htmlBody.includes(token));
  assert.equal((await post('reset-password/check',{token})).valid,true);
});

test('Apps Script 每次只收到不同的一次性票券，領取成功後不能重複使用', async () => {
  const tickets = new Set();
  const { send, claim } = appsScriptMailer(config, async (url, options) => {
    assert.equal(url, config.WOOL_APPS_SCRIPT_URL);
    assert.equal(options.method, 'POST');
    const body = JSON.parse(options.body);
    assert.deepEqual(Object.keys(body), ['ticket']);
    const { ticket } = body;
    assert.ok(/^[A-Za-z0-9_-]{43}$/.test(ticket) && ticket !== info.token);
    tickets.add(ticket);
    assert.ok(claim('無效票券') === null);
    // 以布林值比對，測試失敗時也不列出重設碼。
    assert.ok(isDeepStrictEqual(claim(ticket), info));
    assert.ok(claim(ticket) === null);
    return response(true);
  });
  await send(info);
  await send(info);
  assert.equal(tickets.size, 2);
});

test('未領取、服務拒收、HTTP 錯誤或傳送中斷皆失敗，結束後票券一律失效', async () => {
  for (const [redeem, reply] of [
    [false, () => response(true)],
    [true, () => response(false)],
    [true, () => response(true, 503)],
    [false, () => { throw new Error('模擬傳送中斷'); }]
  ]) {
    let ticket;
    const { send, claim } = appsScriptMailer(config, async (_, options) => {
      ticket = JSON.parse(options.body).ticket;
      if (redeem) claim(ticket);
      return reply();
    });
    await assert.rejects(send(info));
    assert.ok(ticket && claim(ticket) === null);
  }
});

test('票券滿三十秒即失效，即使郵件連結本身仍在有效期內', async t => {
  const start = Date.now();
  let elapsed = 0;
  let expired;
  t.mock.method(Date, 'now', () => start + elapsed);
  const { send, claim } = appsScriptMailer(config, async (_, options) => {
    elapsed = 30000;
    expired = claim(JSON.parse(options.body).ticket) === null;
    return response(true);
  });
  await assert.rejects(send(info));
  assert.equal(expired, true);
});

test('拒絕非 HTTPS 網站、錯誤部署網址及多位收件人，不啟動傳送', async () => {
  let calls = 0;
  const fake = async () => { calls++; return response(true); };
  const url = config.WOOL_APPS_SCRIPT_URL;
  for (const invalid of [
    { WOOL_PUBLIC_URL: 'http://wool.example' },
    { WOOL_APPS_SCRIPT_URL: url.replace('https:', 'http:') },
    { WOOL_APPS_SCRIPT_URL: url.replace('script.google.com', 'script.example') },
    { WOOL_APPS_SCRIPT_URL: url.replace('/exec', '/dev') }
  ]) assert.throws(() => appsScriptMailer({ ...config, ...invalid }, fake));
  const { send } = appsScriptMailer(config, fake);
  for (const separator of [',', ';', '\r\n']) {
    const email = info.email + separator + 'other@wool.test';
    await assert.rejects(send({ ...info, email }));
  }
  assert.equal(calls, 0);
});
