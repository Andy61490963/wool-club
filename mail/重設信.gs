// 專用寄信程式。只從固定網站取得已核發的一次性重設信，不接受外部指定網址、收件人或信件內容。
// 部署前請改成自己的 HTTPS 網站根網址，結尾不含斜線。
const SITE = 'https://wool.example';

function doPost(e) {
  function result(ok) {
    return ContentService.createTextOutput(JSON.stringify({ok:ok})).setMimeType(ContentService.MimeType.JSON);
  }
  try {
    const ticket = JSON.parse(e.postData.contents).ticket;
    if (typeof ticket !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(ticket)) return result(false);
    const response = UrlFetchApp.fetch(SITE + '/api/mail/claim', {
      method:'post', contentType:'application/json', payload:JSON.stringify({ticket:ticket}),
      followRedirects:false, muteHttpExceptions:true
    });
    if (response.getResponseCode() !== 200) return result(false);
    const info = JSON.parse(response.getContentText());
    if (!/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(info.email) ||
        !/^[A-Za-z0-9_-]{43}$/.test(info.token) || !(info.expiresAt*1000 > Date.now())) return result(false);
    const link = SITE + '/#/reset-password/' + info.token;
    const expiry = Utilities.formatDate(new Date(info.expiresAt*1000),'Asia/Taipei','yyyy/MM/dd HH:mm');
    const subject = '重設你的薅分論羊毛密碼';
    const note = '連結限用一次，將於台灣時間 ' + expiry + ' 失效。如果你沒有申請，請忽略這封信。';
    MailApp.sendEmail({
      to:info.email, subject:subject, name:'薅分論羊毛',
      body:subject + '\n\n' + link + '\n\n' + note,
      htmlBody:'<div style="max-width:480px;padding:28px;font:16px/1.7 sans-serif;color:#292038">' +
        '<strong style="color:#6036bd">薅分論羊毛</strong><h1>重設密碼</h1>' +
        '<p>我們收到你的密碼重設申請。請在 15 分鐘內設定新密碼。</p><p><a href="' +
        link + '" style="display:inline-block;background:#6036bd;color:white;text-decoration:none;padding:12px 24px;border-radius:10px">設定新密碼</a></p>' +
        '<p>' + note + '</p></div>'
    });
    return result(true);
  } catch (ignored) {
    return result(false);
  }
}
