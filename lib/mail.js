import {createHash,randomBytes} from 'node:crypto';
import {mkdirSync, readdirSync, unlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

const escape = value => value.replace(/[&<>"']/g, ch=>({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[ch]);
const subject = '重設你的薅分論羊毛密碼';
const idFor = token=>createHash('sha256').update(token).digest('hex');

function message(origin, {email, token, expiresAt}) {
  if (!/^[a-zA-Z0-9_-]{43}$/.test(token)) throw new Error('重設碼格式不符');
  const link = origin + '/#/reset-password/' + token;
  const expiry = new Date(expiresAt*1000).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false});
  const note = '連結限用一次，請在 15 分鐘內完成重設。若你沒有提出申請，請忽略這封信。';
  const html = `<!doctype html><html lang="zh-Hant-TW"><head><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${subject}</title></head>
  <body style="margin:0;padding:40px 16px;background:#f5f4fa;color:#292038;font:16px/1.7 sans-serif">
    <div style="max-width:490px;padding:32px;margin:auto;border-radius:20px;background:white">
      <b style="color:#6036bd">薅分論羊毛</b><h1 style="font-size:25px">重設密碼</h1>
      <p style="overflow-wrap:anywhere">我們收到以 ${escape(email)} 提出的密碼重設申請。</p>
      <p><a style="display:inline-block;background:#6036bd;color:white;padding:12px 24px;border-radius:10px;text-decoration:none" href="${escape(link)}" rel="noreferrer">設定新密碼</a></p>
      <p>${note}</p><small>有效至台灣時間 ${expiry}</small>
    </div>
  </body></html>`;
  return {to:[email],subject,html,text:subject+'\n\n'+link+'\n\n'+note+'\n有效至台灣時間 '+expiry};
}

// 測試信僅存在本機的資料目錄，不透過網站或公開 API 讀取。
export function localMailbox(dir) {
  mkdirSync(dir,{recursive:true,mode:0o700});
  const cleanup = active => {
    for (const file of readdirSync(dir)) {
      const match = /^reset-(\d+)-([a-f0-9]{64})\.html$/.exec(file);
      if (match && !active.has(match[2])) {
        try { unlinkSync(join(dir,file)); }
        catch(e) { if (e.code!=='ENOENT') console.warn('測試信箱有舊信無法移除，連結仍依到期時間失效。'); }
      }
    }
  };
  const send = (info, origin) => {
    const file = `reset-${info.expiresAt}-${idFor(info.token)}.html`;
    writeFileSync(join(dir,file),message(origin,info).html,{flag:'wx',mode:0o600});
  };
  return {send,cleanup};
}

// 只在管理員明確指定寄信模式後使用。連結來源以固定設定為準。
export function resendSender(config, transport=fetch) {
  const {WOOL_MAIL_FROM:from,WOOL_RESEND_KEY:key,WOOL_PUBLIC_URL:base} = config;
  let url;
  try { url = new URL(base); } catch {}
  if (!from || !key || !url || url.protocol!=='https:' || url.href!==url.origin+'/') {
    throw new Error('請設定寄信人、寄信金鑰及網站的 HTTPS 根網址。');
  }
  return async info => {
    const res = await transport('https://api.resend.com/emails', {
      method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},
      body: JSON.stringify({from,...message(url.origin,info)})
    });
    if (!res.ok) throw new Error('寄信服務未接受請求');
  };
}

// 呼叫 Apps Script 時只交付一次性票券。收件人與重設碼由腳本透過本站的固定網址領取。
export function appsScriptMailer(config, transport=fetch) {
  const { WOOL_APPS_SCRIPT_URL:url, WOOL_PUBLIC_URL:origin } = config;
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]{32,256}\/exec$/.test(url) ||
      !origin?.startsWith('https://') || new URL(origin).origin !== origin) {
    throw new Error('請設定 Apps Script 部署網址及網站的 HTTPS 根網址。');
  }
  const pending = new Map();
  function claim(ticket) {
    const job = pending.get(ticket);
    if (!job) return null;
    pending.delete(ticket);
    if (job.deadline <= Date.now()) return null;
    job.claimed = true;
    return job.info;
  }
  async function send({email,token,expiresAt}) {
    if (!/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(email) ||
        !/^[A-Za-z0-9_-]{43}$/.test(token) || !Number.isInteger(expiresAt) ||
        expiresAt*1000 <= Date.now()) throw new Error('重設信資料有誤');
    const ticket = randomBytes(32).toString('base64url');
    const job = {info:{email,token,expiresAt}, deadline:Date.now()+30000, claimed:false};
    pending.set(ticket,job);
    try {
      // Apps Script 的 ContentService 會將回應導向 googleusercontent.com。
      const res = await transport(url, {
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket}),
        signal:AbortSignal.timeout(35000)
      });
      if (!res.ok || !job.claimed || (await res.json()).ok !== true) {
        throw new Error('Google 未確認寄信完成');
      }
    } finally {
      pending.delete(ticket);
    }
  }
  return {send,claim};
}
