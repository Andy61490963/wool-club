const symbols = {
  plus:'M5 12h14M12 5v14', back:'M20 12H4m7-7-7 7 7 7', right:'m9 5 7 7-7 7',
  arrow:'M4 12h16m-7-7 7 7-7 7', close:'M5 5l14 14M19 5 5 19',
  copy:'M9 9h12v12H9zM15 5V3H3v12h2', exit:'M10 3H4v18h6m-1-9h12m-4-4 4 4-4 4',
  bag:'M4 8h16l1 13H3L4 8zm4 2V7a4 4 0 0 1 8 0v3',
  check:'m4 12 5 5L20 6',settings:'M3 7h4m6 0h8M3 17h9m6 0h3M7 7a3 3 0 1 0 6 0 3 3 0 0 0-6 0M12 17a3 3 0 1 0 6 0 3 3 0 0 0-6 0',
  join:'M15 21v-2a6 5 0 0 0-6-5H8a6 5 0 0 0-6 5v2M5 7a3.5 3.5 0 1 0 7 0 3.5 3.5 0 0 0-7 0M19 7v7m-3.5-3.5h7',
  group:'M2 20v-1a6 5 0 0 1 6-5h2a6 5 0 0 1 6 5v1M16 5a3 3 0 1 1 0 6m2 3a5 5 0 0 1 4 5M5.5 8a3.5 3.5 0 1 0 7 0 3.5 3.5 0 0 0-7 0',
  info:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 11v5m0-8v.1',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 6v6l4 3',
  spark:'m12 2 2.7 7.3L22 12l-7.3 2.7L12 22l-2.7-7.3L2 12l7.3-2.7Z',
  lock:'M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2M8 10V7a4 4 0 0 1 8 0v3m-4 4v3'
};
export const icon = name => `<svg class="ic" aria-hidden="true" viewBox="0 0 24 24"><path d="${symbols[name]}"/></svg>`;
const art = `<svg class="shopper" aria-hidden="true" viewBox="0 0 154 130"><use href="#shopper"/></svg>`;
const avatar = (name,n=0)=>`<span class="avatar c${n%5}" aria-hidden="true">${esc(Array.from(name).at(-1))}</span>`;
export const esc = value => String(value ?? '').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
export const stamp = n=>new Date(n*1000).toLocaleString('zh-TW',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
export const rules = {points:'分潤價值配對',reserved:'保留輪值',rotate:'純輪值'};
export const platformName = platform=>platform==='coupang'?'酷澎':'蝦皮';
export const platformTag = platform=>`<span class="platform ${platform}">${platformName(platform)}</span>`;
export function platformSelector(site='shopee') {
  return `<fieldset><legend>購物平台</legend><div class="platforms">
    <label><input type="radio" name="platform" value="shopee" ${site==='shopee'?'checked':''}>蝦皮</label>
    <label><input type="radio" name="platform" value="coupang" ${site==='coupang'?'checked':''}>酷澎 Coupang</label>
  </div></fieldset>`;
}
const labels = {assigned:'等候推薦',queued:'排隊中',cancelled:'已取消',unmatched:'無人可接',pending:'待模擬核對',confirmed:'已核准',unknown:'無法確認買家',rejected:'未成立',reversed:'已退貨'};
const btn = (action,label,cls='btn',id='') => `<button type="button" class="${cls}" data-action="${action}" data-id="${esc(id)}">${label}</button>`;
const brand = `<a class="brand" href="#/"><svg aria-hidden="true" viewBox="0 0 64 64"><use href="#wool"/></svg>薅分論羊毛</a>`;
const error = '<p class="error" role="alert"></p>';
export function top(user,groups) {
  const count=groups.filter(g=>g.task).length;
  return `<div class="wrap bar">${brand}<div class="right">
    ${user ? `<a class="mine" href="#/">${icon('group')}我的群組${count?`<b class="counter">${count}</b>`:''}</a>
    <button class="account" data-action="account" aria-label="會員帳戶">${avatar(user.name)}<span>${esc(user.name)}</span></button>`:
    `<span class="subtle">${icon('lock')} 私人邀請制</span>`}
  </div></div>`;
}

function cover() {
  return `<div class="cover" aria-hidden="true">
  <svg viewBox="0 0 520 280" class="scene">
    <path fill="#e1d7ff" d="M0 214Q140 155 284 215Q360 138 520 168V280H0Z"/>
    <path fill="#c6b2fa" d="M0 244Q190 206 300 247Q432 190 520 206V280H0Z"/>
    <path fill="#fff" opacity=".95" d="M352 55q-3-20 20-20c6-29 47-27 51 0q26-1 23 20ZM63 100q-2-13 15-14c3-19 32-22 38 0q18 0 18 14Z"/>
    <path d="M69 152Q133 134 167 158T323 100Q333 73 374 83Q439 92 454 129" fill="none" stroke="#916AD5" stroke-dasharray="3 8" stroke-linecap="round" stroke-width="3"/>
    <g transform="translate(385,104) rotate(10 35 35)" stroke="#362749" stroke-linejoin="round" stroke-width="3">
      <path fill="#ffbd86" d="M0 22 43 8 80 22 39 38ZM0 22v50l39 16V38Z"/>
      <path fill="#ff945e" d="M39 38 80 22v50L39 88Z"/>
      <path fill="#fff4d5" d="m14 17 39 15v20l12-5V28L27 13Z"/>
      <path d="M9 62l16 6" fill="none"/>
    </g>
    <g transform="translate(44 135) rotate(-10 45 50)" stroke="#362749" stroke-linejoin="round" stroke-width="3">
      <rect width="96" height="76" rx="12" fill="#fff"/>
      <path d="M16 19h32m-32 13h62m-62 11h42" fill="none" stroke="#9573d8" stroke-linecap="round" stroke-width="5"/>
      <circle cx="78" cy="66" r="21" fill="#b9edce"/>
      <path d="m68 66 7 7 13-15" fill="none" stroke-width="4" stroke-linecap="round"/>
    </g>
    <use href="#shopper" x="117" y="7" width="282" height="256"/>
    <path stroke="#6944BA" d="M158 43v24m-12-12h24m218 166v18m-9-9h18" stroke-width="5" stroke-linecap="round"/>
  </svg></div>`;
}

const googleMark = `<svg aria-hidden="true" width="20" height="20" viewBox="0 0 18 18">
  <path fill="#4285F4" d="M17.64 9.205c0-.639-.057-1.252-.164-1.841H9v3.481h4.844a4.14 4.14 0 0 1-1.796 2.716v2.258h2.909c1.702-1.567 2.683-3.875 2.683-6.614Z"/>
  <path fill="#34A853" d="M9 18c2.43 0 4.467-.806 5.956-2.181l-2.909-2.258c-.806.54-1.836.859-3.047.859-2.344 0-4.328-1.583-5.036-3.711H.957v2.332A9 9 0 0 0 9 18Z"/>
  <path fill="#FBBC05" d="M3.964 10.709A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.709V4.959H.957A9.005 9.005 0 0 0 0 9c0 1.452.348 2.827.957 4.041l3.007-2.332Z"/>
  <path fill="#EA4335" d="M9 3.58c1.321 0 2.508.454 3.441 1.346l2.581-2.581C13.463.892 11.426 0 9 0A9 9 0 0 0 .957 4.959l3.007 2.332C4.672 5.163 6.656 3.58 9 3.58Z"/>
</svg>`;

const googleErrors = new Map([
  ['cancelled','你已取消 Google 授權，隨時可以再試。'],
  ['existing','這個信箱已有會員帳號。請先用密碼登入，再從「會員帳戶」連結 Google 帳戶。'],
  ['mismatch','請選擇與本站會員信箱相同的 Google 帳戶。'],
  ['conflict','這個 Google 帳戶或本站帳號已有其他連結，請確認你選擇的帳戶。'],
  ['unverified','請使用已驗證的 Gmail 或 Google 管理的機構信箱。'],
  ['expired','這次 Google 授權已失效，請重新操作。'],
  ['unavailable','暫時無法使用 Google 登入，請稍後再試。']
]);

export function googleMessage(hash, linked) {
  if (hash === '#/google/linked' && linked) return '已連結 Google 帳戶，下次可直接使用 Google 登入。';
  const code = /^#\/google\/error\/([a-z]+)$/.exec(hash)?.[1];
  return googleErrors.get(code) || '無法完成 Google 授權，請重新操作。';
}

export function googleAccount(enabled, linked) {
  if (!enabled) return '';
  if (linked) return `<p class="google-linked">${googleMark} 已連結 Google 帳戶 ${icon('check')}</p>`;
  return `<a class="google-action" href="/auth/google/start?link=1">${googleMark} 連結 Google 帳戶</a>
    <p class="help">請選擇與會員信箱相同的 Google 帳戶，之後可直接用 Google 登入。</p>`;
}

function authContent(mode, email, delivery, googleEnabled) {
  const emailField = `<label>電子信箱<input name="email" type="email" autocomplete="username" maxlength="254" autocapitalize="none" spellcheck="false" placeholder="name@example.com" value="${esc(email)}" required></label>`;
  const back = btn('login',icon('back')+'返回登入','link back-login');
  const send = label=>`${error}<button class="btn main full" type="submit">${label} ${icon('arrow')}</button>`;
  if (mode==='forgot') {
    if (delivery==='disabled') {
      return `${back}<h2>忘記密碼？</h2>
      <p class="muted" role="status">本站尚未啟用寄信服務，目前無法寄送重設連結。請聯絡網站管理員。</p>`;
    }
    return `${back}<h2>忘記密碼？</h2>
      <p class="muted">輸入註冊時使用的電子信箱。重設連結限用一次，15 分鐘內有效。</p>
      <form id="forgot">${emailField}
      ${delivery==='local'?'<p class="localmail">目前是本機測試模式。重設信會存到網站資料夾的 <strong>data／mail</strong>，不會寄到外部信箱。</p>':''}
      ${send(delivery==='local'?'建立重設信':'寄送重設連結')}</form>`;
  }
  if (mode==='sent') {
    return `<span class="mark c2">${icon('check')}</span><h2>請查看${delivery==='local'?'本機測試信箱':'電子信箱'}</h2>
      <p class="muted">如果 <b>${esc(email)}</b> 已註冊，系統會為這個帳號建立重設信。</p>
      ${delivery==='local'?`<div class="localmail">在執行網站的電腦上，開啟專案內的 <b>data／mail</b> 資料夾。用瀏覽器開啟最新的 HTML 信件，確認收件人後按「設定新密碼」。</div>`:'<p class="help">如果沒看到信件，請查看垃圾郵件資料夾，並確認信箱拼字正確。</p>'}
      <p class="help">連結 15 分鐘內有效。1 分鐘內重複申請會沿用上一封信。</p>
      ${btn('login','返回登入','btn main full')}${btn('forgot','重新申請或修改信箱','link full')}${error}`;
  }
  if (mode==='reset') {
    return `<span class="mark c0">${icon('lock')}</span><h2>設定新密碼</h2>
      <p class="muted">請使用與原密碼不同的密碼。完成後，這個帳號在所有裝置都需要重新登入。</p>
      <form id="reset">
        <label>新密碼<input name="password" type="password" autocomplete="new-password" minlength="8" maxlength="128" placeholder="至少 8 個字元" required></label>
        <label>確認新密碼<input name="confirmPassword" type="password" autocomplete="new-password" minlength="8" maxlength="128" placeholder="再輸入一次新密碼" required></label>
        ${send('重設密碼')}
      </form>${back}`;
  }
  if (mode==='invalid') {
    return `<span class="mark c1">${icon('clock')}</span><h2>重設連結已失效</h2>
      <p class="muted">這個連結可能已用過、過期或不完整。請重新申請，並開啟最新一封信。</p>
      ${btn('forgot','重新申請重設信','btn main full')}${back}${error}`;
  }
  const signup=mode==='register';
  const googleLogin = googleEnabled ? `<a class="google-action" href="/auth/google/start">${googleMark} 使用 Google 帳戶登入</a>
    <div class="auth-divider">或使用電子信箱${signup?'註冊':'登入'}</div>` : '';
  return `<div class="switch"><button data-action="login" aria-pressed="${!signup}">登入</button><button data-action="register" aria-pressed="${signup}">註冊</button></div>
    <h2>${signup?'建立會員帳號':'歡迎回來'}</h2>
    ${mode==='changed'?'<p class="changed" role="status">密碼已更新，請用電子信箱和新密碼登入。</p>':
      `<p class="muted">${signup?'註冊後可以建立群組，或先用示範群體驗。':googleEnabled?'登入後即可查看你的群組與推薦任務。':'請用註冊時的電子信箱與密碼登入。'}</p>`}
    ${googleLogin}
    <form id="auth" data-kind="${signup?'register':'login'}">
      ${signup?'<label>暱稱<input name="name" maxlength="24" autocomplete="nickname" placeholder="群組裡的顯示名稱" required></label>':''}
      ${emailField}
      <div class="password-row"><label for="authPassword">密碼</label>${signup?'':btn('forgot','忘記密碼？','link')}</div>
      <input id="authPassword" name="password" type="password" autocomplete="${signup?'new-password':'current-password'}" minlength="8" maxlength="128" placeholder="${signup?'至少 8 個字元':'請輸入密碼'}" required>
      ${send(signup?'建立帳號':'登入')}
    </form>
    <p class="tiny center">本站帳號獨立使用，請勿輸入電商平台密碼。</p>`;
}

export function authPage(mode, email='', delivery='', googleEnabled=false) {
  return `<section class="auth wrap">
    <div class="poster">
      <div class="intro"><span class="kicker">${icon('spark')} 群組購物互助</span>
      <h1>這次換誰推薦？</h1>
      <p>想在蝦皮或酷澎買東西？在群組提出需求，<br>讓朋友依分潤價值和輪值推薦商品。</p></div>
      ${cover()}
    </div>
    <div class="authbox">${authContent(mode,email,delivery,googleEnabled)}</div>
  </section>`;
}

const groupActions = `<div class="buttons">${btn('join',icon('join')+'加入群組')}${btn('new',icon('plus')+'建立群組','btn main')}</div>`;
export function home(groups) {
  const demo = groups.find(g=>g.demo);
  return `<div class="wrap content"><div class="heading"><div><p class="kicker">${groups.length} 個群組</p><h1>我的群組</h1></div>${groupActions}</div>
   ${!demo?`<section class="welcome"><div><span class="tag">私人示範群</span><h2>一個人也能試配對</h2>
   <p>與三位虛擬成員試用推薦、購買結算和退貨流程。<br>體驗紀錄會和你的其他群組分開保存。</p>
   ${btn('demo','開啟示範群'+icon('arrow'),'btn dark')}</div>${art}</section>`:''}
   ${!groups.length?`<section class="guide"><article>${icon('group')}<h3>找朋友一起加入</h3><p>建立群組後，分享限用一次的邀請碼。已有邀請碼可以直接加入。</p></article>
    <article>${icon('bag')}<h3>提出購物需求</h3><p>填入想買的商品，系統會排除自己，自動選出一位推薦人。</p></article>
    <article>${icon('spark')}<h3>輪流取得推薦機會</h3><p>每創造 1 元模擬分潤，可累積 1 點貢獻值，優先配對相近的需求。</p></article></section>`:
    `<div class="tiles">${groups.map((g,i)=>`<a class="card tile" href="#/group/${g.id}">
      <div class="row"><span class="mark c${i%5}">${icon(g.demo?'spark':'group')}</span>${g.task?'<span class="tag orange">有推薦任務</span>':''}${icon('right')}</div>
      <h2>${esc(g.name)}</h2><p>${g.demo?'私人示範群':g.role==='owner'?'群主':'成員'}　·　${g.count} 人　·　${rules[g.mode]}</p>
      <div class="row tilefoot"><b>${fmt(g.points)} 點貢獻值</b>${g.active?'接受推薦任務':'已暫停接案'}</div></a>`).join('')}</div>`}
    </div>`;
}

const timer = n=>`<span class="timer" data-until="${n}"></span>`;
function record(r,task){
  const isPending=r.status==='assigned', state=r.outcome||r.status;
  let action='';
  if(task && isPending) action=btn('task','處理推薦','btn main compact',r.assignmentId);
  else if(!task && (isPending || state==='queued')) action=btn('cancel','取消需求','btn compact',r.id);
  else if(!task && r.outcome === 'pending') action=`<a class="btn compact main" href="${r.link}">開啟模擬連結</a>`;
  else if(!task && r.outcome === 'confirmed') action=btn('refund','模擬退貨','btn compact',r.id);
  else if(!task && (state==='unmatched'||state==='cancelled')) action=btn('again','重新提出','btn compact',r.id);
  const who=task ? esc(r.buyerName)+' 想買':r.providerName?esc(r.providerName)+' 推薦':state==='unmatched'?'目前沒有其他人可接':'';
  return `<article class="record"><div class="grow">
    <div class="meta">${platformTag(r.platform)}<span class="tag ${isPending || state==='pending'?'orange':state==='confirmed'?'green':'gray'}">${task && isPending?'輪到你推薦':task && state==='pending'?'已交付':labels[state]}</span>
    ${isPending ? timer(r.expiresAt):stamp(r.createdAt)}</div>
    <button class="item" data-action="detail" data-id="${r.id}">${esc(r.item)}</button>
    <p>${who}${r.rule?' · '+rules[r.rule]:''}</p>${amountLine(r)}</div>${action}</article>`;
}

function stream(data,tab) {
  const pending=data.tasks.filter(r=>r.status==='assigned').length;
  const titles = {requests:'我的需求',tasks:'推薦任務',events:'貢獻明細'};
  const empty = {requests:['還沒有購物需求','新增一筆商品，就可以開始配對。'],tasks:['目前沒有推薦任務',data.group.active?'輪到你時，新任務會顯示在這裡。':'重新開啟接案，才能收到新任務。'],events:['還沒有貢獻值異動','購買與推薦核准後，可在這裡查看結算與退貨紀錄。']};
  const kind={earn:'購買核准',spend:'推薦成交',reverse:'買家退貨扣回',restore:'推薦退貨返還'};
  const list = data[tab];
  return `<section class="card stream"><nav class="tabs" aria-label="我的紀錄">${Object.entries(titles).map(([key,title])=>
   `<a href="#/group/${data.group.id}/${key}" aria-current="${key===tab?'page':'false'}">${title}${key==='tasks'&&pending?' <b class="counter">'+pending+'</b>':''}</a>`).join('')}</nav>
    ${!list.length ? `<div class="empty">${icon(tab==='events'?'spark':'bag')}<h3>${empty[tab][0]}</h3><p>${empty[tab][1]}</p></div>`:
      list.map(row=>tab!=='events'?record(row,tab==='tasks'):`<article class="record"><div class="grow"><small>${platformTag(row.platform)} ${stamp(row.createdAt)}　·　${row.legacy?'舊制 · '+(row.kind==='spend'?'交付扣分':kind[row.kind]):kind[row.kind]}</small>
       <h3>${esc(row.item)}</h3></div><b class="delta ${row.delta>0?'pos':''}">${(row.delta>0?'+':'')+fmt(row.delta)}</b></article>`).join('')}
    </section>`;
}

export function dashboard(user,data,tab) {
  const {group:g,members,queue,nextRule}=data;
  const sorted=[...queue.map(id=>members.find(m=>m.id===id)),...members.filter(m=>!queue.includes(m.id))];
  const net = kinds => data.events.reduce((n,e)=>n+(!e.legacy && kinds.includes(e.kind)?Math.round(e.delta*100):0),0)/100;
  const created=net(['earn','reverse']), received=-net(['spend','restore']);
  const me=members.find(m=>m.id===user.id);
  const pending=data.tasks.find(r=>r.status==='assigned');
  return `<div class="wrap content">
    <a class="back" href="#/">${icon('back')} 所有群組</a>
    <div class="heading"><div><h1>${esc(g.name)}</h1><div class="summary">${g.demo?'<span class="tag">私人示範群</span>':''}${g.count} 位成員　·　${rules[g.mode]}　·　蝦皮、酷澎模擬</div></div>
      <div class="buttons">${g.role==='owner'&&!g.demo?btn('invite',icon('join')+'邀請成員'):''}${btn('manage',icon('settings')+'群組設定')}</div>
    </div>
    <div class="board">
      <div class="stack">
       <section class="welcome prompt"><div><h2>今天想買什麼？</h2><p>${queue.length?nextRule==='points'?'填入商品金額，優先配對貢獻值足夠且最接近預估分潤的群友。':'依輪值順序，預計由 '+esc(sorted[0].name)+' 推薦。':'目前沒有其他人可推薦，請等成員加入或恢復接案。'}</p>
         ${btn('compose',icon('plus')+'新增需求','btn main')}</div>${art}</section>
       ${pending && tab!=='tasks'?`<div class="alert row"><div><b>輪到你推薦了</b><p>${esc(pending.item)}　${timer(pending.expiresAt)}</p></div>${btn('task','處理任務','btn compact',pending.assignmentId)}</div>`:''}
       ${g.demo?`<div class="demo row"><p>${icon('spark')} 想試試當推薦人？</p>${btn('sample','模擬成員提需求'+icon('arrow'),'link')}</div>`:''}
       ${stream(data,tab)}
      </div>
      <aside class="stack">
        <section class="card stats"><div class="row"><h2>我的紀錄</h2>${btn('rules',icon('info')+'配對規則','link')}</div>
        <div class="numbers"><div>貢獻值餘額<strong>${fmt(g.points)} <small>點</small></strong></div><div>已交付推薦<strong>${me.count} <small>次</small></strong></div></div>
        ${g.mode==='points'||g.held?`<div class="accounting"><div>可用貢獻值 <b>${fmt(g.points-g.held)} 點</b></div><div>待核對保留 <b>${fmt(g.held)} 點</b></div><div>已創造分潤 <b>NT$ ${fmt(created)}</b></div><div>已獲得分潤 <b>NT$ ${fmt(received)}</b></div><small>僅統計新制模擬分潤，已扣除退貨。</small></div>`:''}
        <div class="row accept"><b>接受推薦任務</b><button class="toggle" role="switch" aria-checked="${g.active}" aria-label="接受推薦任務" data-action="toggle"><span></span></button></div></section>
        <section class="card lineup"><div class="row"><h2>群內輪序</h2><span class="tag">${rules[nextRule]}</span></div>
         <p class="muted">以你為買家，依等候順序列出。價值配對會依每筆預估分潤調整人選。</p>
         ${sorted.map((m,i)=>`<div class="person"><span class="rank">${i<queue.length?String(i+1).padStart(2,'0'):'–'}</span>
          ${avatar(m.name,i)}<b class="grow">${esc(m.name)}${m.id===user.id?'（你）':''}</b><small>${m.id===user.id?'買家':!m.active?'暫停':m.bot?'模擬成員':m.role==='owner'?'群主':'成員'}</small></div>`).join('')}
        </section>
      </aside>
    </div></div>`;
}

export function panel(title,content) {
  return `<div class="row modaltop"><h2 id="modalTitle">${esc(title)}</h2><button class="x" data-action="close" aria-label="關閉">${icon('close')}</button></div>${content}${error}`;
}

export const fmt = n => (Math.round(n*100)/100 || 0).toLocaleString('zh-TW',{maximumFractionDigits:2});
function amountLine(r){
  if(r.price==null)return '<p>舊制訂單 · 按原積分規則處理</p>';
  const final=r.commission==null?'':r.outcome==='reversed'?' · 已退貨，全額沖回':
    ' · 實付 NT$ '+fmt(r.paid)+' · 核准分潤 NT$ '+fmt(r.commission);
  return `<p>商品 NT$ ${fmt(r.price)} · 預估分潤 NT$ ${fmt(r.estimate)}${final}</p>`;
}
export function priceInput(price='',paid=false) {
  return `<label>${paid?'模擬實付金額':'商品總額'}（NT$）<input type="number" inputmode="numeric" required name="${paid?'paid':'price'}" min="1" max="${paid?price:10000000}" step="1" value="${esc(price)}" placeholder="請填整數金額"></label>
    <p class="help" aria-live="polite" id="estimate">${amountHint(price,paid)}</p>`;
}
export function amountHint(price,paid){
  return price>0?'模擬分潤率 5% · '+(paid?'核准':'預估')+'分潤 NT$ '+fmt(price/20):'模擬分潤率 5% · 輸入金額後試算';
}

export function compose(r={}) {
  return `<form id="compose">${platformSelector(r.platform)}
    <label>商品名稱<input required name="item" maxlength="100" placeholder="例如 無香洗衣精補充包" value="${esc(r.item)}"></label>
    ${priceInput(r.price??'')}
    <label>商品原址 <small>選填</small><input name="url" type="url" maxlength="2048" placeholder="https://shopee.tw/product/123/456" value="${esc(r.url)}"></label>
    <p class="help">可只填商品名稱。網址須為所選平台的台灣完整商品頁，不支援短網址。</p>
    <label>規格與備註 <small>選填</small><textarea name="note" maxlength="300" rows="3" placeholder="尺寸、容量或數量">${esc(r.note)}</textarea></label>
    <p class="help">只有你和被指派的推薦人看得到商品內容，請勿填入個人資料。</p>
    <button class="btn main full">送出並配對 ${icon('arrow')}</button></form>`;
}

export function product(r){
  return `<div class="product">${platformTag(r.platform)} <span class="tag">${rules[r.rule]||labels[r.status]}</span><h3>${esc(r.item)}</h3>
   <p>${esc(r.buyerName)} 想買${r.providerName?' · '+esc(r.providerName)+' 推薦':''}</p>
   ${amountLine(r)}
   ${r.note?`<p class="note">${esc(r.note)}</p>`:''}${r.url?`<small>${esc(r.url)}</small>`:''}</div>`;
}

export function checkout(r) {
  const opts=[['confirmed','模擬購買成功','訂單通過核准，且確認由本人購買。'],['unknown','無法確認買家','連結有成交，但無法證明是你購買。'],['rejected','未購買或取消','不會異動貢獻值。']];
  return product(r)+`<p class="muted">這是站內測試連結，不會向${platformName(r.platform)}送出訂單或產生金流。</p>`+
    (r.outcome==='pending'?(r.price!=null?priceInput(r.price,true):'')+opts.map(([id,label,desc])=>btn('outcome',`<span>${label}<small>${desc}</small></span>${icon('right')}`,'option',id)).join(''):
      `<p class="result">本筆結果為「${labels[r.outcome]}」。</p>`);
}

export function settings(data) {
  const {group:g,members,invites}=data,owner=g.role==='owner';
  return `<div class="row setting"><span>配對模式</span>${owner?btn('mode',rules[g.mode]+' · 切換','link'):'<b>'+rules[g.mode]+'</b>'}</div>
   <p class="muted">${g.demo?'示範群僅供本人使用，三位虛擬成員會自動回覆。':'本群採邀請制。暫停接案後仍可提出購物需求。'}</p>
   <h3 class="sectiontitle">群組成員 · ${g.count}</h3>
   ${members.map((m,i)=>`<div class="person">${avatar(m.name,i)}<b class="grow">${esc(m.name)}</b><small>${m.role==='owner'?'群主':m.bot?'模擬成員':m.active?'接案中':'暫停'}</small>${owner&&!g.demo&&m.role!=='owner'?btn('remove','移除','link danger',m.id):''}</div>`).join('')}
   ${owner&&!g.demo?`<h3 class="sectiontitle">有效邀請 · ${invites.length}</h3>
    ${invites.map(i=>`<div class="row"><small>${i.id.slice(0,6)} · ${stamp(i.expiresAt)} 到期</small>${btn('revoke','撤銷','link danger',i.id)}</div>`).join('')}
    ${btn('invite',icon('join')+'建立邀請碼','btn full')}`:''}
   ${owner?'':btn('leave','退出群組','btn full danger')}`;
}
