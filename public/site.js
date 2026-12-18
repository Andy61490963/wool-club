import * as v from './views.js';
const $ = id=>document.getElementById(id);
const app=$('app'), modal=$('modal');
const {esc,icon}=v;
let user=null, groups=[], data=null, busy=false, version=0, serverDiff=0;
let resetToken='', authEmail='', delivery='';
let googleEnabled=false, googleLinked=false;
let timer, confirmAction, checkoutId, lastRender='', lastTop='', connected=true;
const atGroup = (gid,tab='requests')=>'#/group/'+gid+'/'+tab;
const endPoint = path=>'/groups/'+data.group.id+(path?'/'+path:'');
const pathInfo = ()=>location.hash.match(/^#\/group\/([\w-]+)(?:\/(requests|tasks|events|mock)(?:\/([\w-]+))?)?$/);
const uid = ()=>crypto.randomUUID();

async function api(path, body, key){
  const init=body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json',...(key?{'Idempotency-Key':key}:{})},body:JSON.stringify(body)};
  const res=await fetch('/api'+path,{...init,signal:AbortSignal.timeout(12000)});
  const value=await res.json();
  if(!res.ok) {
    const err=new Error(value.error || '請再試一次');
    err.status=res.status;
    throw err;
  }
  return value;
}
function toast(message){
  clearTimeout(timer);
  $('toast').textContent=message;
  $('toast').hidden=false;
  timer=setTimeout(()=>$('toast').hidden=true,4100);
}
function show(title,html) {
  $('toast').hidden=true;
  modal.innerHTML=v.panel(title,html);
  if(!modal.open)modal.showModal();
  modal.scrollTop=0;
  modal.querySelector('input:not([type=radio])')?.focus();
}
function close(){
  if(checkoutId && pathInfo()?.[2]==='mock') {
    history.replaceState(null,'',atGroup(data.group.id));
  }
  modal.close();
  modal.innerHTML='';
  confirmAction=null;
  checkoutId=null;
}
modal.addEventListener('cancel',e=>{e.preventDefault();if(!busy)close();});
const submit = text=>`<button class="btn main full">${text}</button>`;
function ask(title,message,label,action) {
  confirmAction=action;
  show(title,`<p class="muted">${esc(message)}</p><button type="button" class="btn main full" data-action="confirm">${esc(label)}</button>`);
}
function clocks(){
  const now=(Date.now()+serverDiff)/1000;
  document.querySelectorAll('[data-until]').forEach(el=>{
    const secs=Math.ceil(Number(el.dataset.until)-now);
    el.textContent=secs>0?'剩 '+Math.floor(secs/60)+' 分 '+String(secs%60).padStart(2,'0')+' 秒':'正在重新配對';
  });
}
function paint(renderKey,render){
  if(lastRender===renderKey)return;
  lastRender=renderKey;
  app.innerHTML=render();
}
function updateTop(){
  const html=v.top(user,groups);
  if(lastTop!==html){$('top').innerHTML=html; lastTop=html;}
}
function resetAuth(mode='login'){
  if(modal.open)close();
  user=null;groups=[];data=null;googleLinked=false;
  if(mode!=='reset')resetToken='';
  updateTop();
  paint('auth'+mode+googleEnabled,()=>v.authPage(mode,authEmail,delivery,googleEnabled));
}
async function enterReset(hash){
  const token=hash.split('/')[2] || '';
  // 只在這個頁面的記憶體中保留連結，不放進瀏覽器儲存空間。
  history.replaceState(null,'','#/');
  const ticket=++version;
  // 從信件直接進站時也要取得返回登入頁所需的選項，但不能用會員首頁取代重設頁。
  const [checked,profile]=await Promise.all([
    /^[\w-]{43}$/.test(token)?api('/reset-password/check',{token}):{valid:false},
    api('/me').catch(()=>null)
  ]);
  if(ticket!==version)return;
  if(profile)googleEnabled=profile.googleEnabled===true;
  resetToken=checked.valid?token:'';
  resetAuth(checked.valid?'reset':'invalid');
}
function openOrder(id) {
  const row=data.requests.find(r=>r.id===id && r.status==='delivered');
  if(!row){
    history.replaceState(null,'',atGroup(data.group.id));
    toast('找不到這筆推薦。');
    return;
  }
  checkoutId=row.id;
  show(v.platformName(row.platform)+'模擬訂單',v.checkout(row));
}
async function refresh(){
  if(location.hash.startsWith('#/reset-password/'))return enterReset(location.hash);
  const ticket=++version;
  const route=pathInfo();
  const profile=await api('/me');
  if(ticket!==version)return;
  googleEnabled=profile.googleEnabled===true;
  googleLinked=Boolean(profile.user) && profile.googleLinked===true;
  // 網址只決定提示內容。登入和連結狀態一律以伺服器回傳的會員資料為準。
  const callback=location.hash.startsWith('#/google/')?location.hash:'';
  if(callback)history.replaceState(null,'','#/');
  if(!profile.user){
    resetAuth();
    if(callback)app.querySelector('.error').textContent=v.googleMessage(callback,false);
    return;
  }
  if(user && profile.user.id!==user.id) {
    close();
    user=null;groups=[];data=null;
    history.replaceState(null,'','#/');
    return refresh();
  }
  user=profile.user; groups=profile.groups;
  updateTop();
  if(!route || !groups.some(g=>g.id===route[1])){
    if(route) {
      if(modal.open)close();
      history.replaceState(null,'','#/');
      toast('目前無法進入這個群組。');
    }
    data=null;
    paint('home'+JSON.stringify(groups),()=>v.home(groups));
    if(callback){
      const message=v.googleMessage(callback,googleLinked);
      if(callback==='#/google/linked' && googleLinked)toast(message);
      else {
        actions.account();
        modal.querySelector('.error').textContent=message;
      }
    }
    return;
  }
  const gid=route[1], tab=route[2]==='mock'?'requests':route[2]||'requests';
  const {now,...view}=await api('/groups/'+gid);
  if(ticket!==version)return;
  serverDiff=now*1000-Date.now();
  data=view;
  paint(tab+JSON.stringify(data),()=>v.dashboard(user,data,tab));
  clocks();
  if(route[2]==='mock' && !modal.open)openOrder(route[3]);
}
function handle(e){
  if(e.status===401 && user){resetAuth();toast('登入已失效，請重新登入。');return;}
  const msg=e.status ? e.message : '暫時無法連線，請確認網站已啟動後再試。';
  const error=modal.open ? modal.querySelector('.error'):app.querySelector('.error');
  if(error)error.textContent=msg;
  else toast(msg);
  if(!e.status)console.error(e);
}
async function run(action,button) {
  if(busy)return;
  busy=true;
  ++version;
  if(button)button.disabled=true;
  try{await action();}
  catch(e){handle(e);}
  finally{busy=false;if(button)button.disabled=false;}
}
async function go(hash){
  if(modal.open)close();
  if(hash && hash!==location.hash)history.pushState(null,'',hash);
  await refresh();
}
async function change(path,body,message,tab,key) {
  const gid=data.group.id;
  const result=await api(endPoint(path),body,key);
  await go(tab ? atGroup(gid,tab):null);
  if(message)toast(message);
  return result;
}
function taskPanel(r){
  show('回覆推薦任務',v.product(r)+
   `<p class="muted">確認商品後，網站會產生一筆${v.platformName(r.platform)}模擬連結並交付給買家。${r.rule==='rotate'?'純輪值不計貢獻值。':r.price==null?'舊訂單沿用原積分規則。':'交付後先保留 '+v.fmt(r.estimate)+' 點，核准時依實付金額結算。未成交會解除保留。'}</p>
    <div class="row settle"><span data-until="${r.expiresAt}"></span>${uBtn('decline','婉拒並轉派',r.assignmentId,'link')}</div>
    ${uBtn('deliver','交付模擬連結',r.assignmentId,'btn main full')}`);
  clocks();
}
function uBtn(action,text,id='',cls='btn'){
  return `<button type="button" class="${cls}" data-action="${action}" data-id="${esc(id)}">${text}</button>`;
}
function compose(row) {
  show('新增商品需求',v.compose(row));
  $('compose').dataset.key=uid();
  updateUrlHint();
}
function updateUrlHint(){
  const form=$('compose');
  if(!form)return;
  form.elements.url.placeholder=form.elements.platform.value==='coupang'?'https://www.tw.coupang.com/products/123':'https://shopee.tw/product/123/456';
}
document.addEventListener('change',e=>{if(e.target.name==='platform')updateUrlHint();});
modal.addEventListener('input',({target})=>{
  if(target.name==='price'||target.name==='paid'){
    $('estimate').textContent=target.validity.valid?v.amountHint(target.valueAsNumber,target.name==='paid'):'請填 1 至 '+target.max+' 元的整數';
  }
});

const actions={
  login(){
    authEmail=app.querySelector('input[name=email]')?.value.trim()??authEmail;
    resetAuth();
  },
  register(){
    authEmail=app.querySelector('input[name=email]')?.value.trim()??authEmail;
    resetAuth('register');
  },
  async forgot(){
    authEmail=app.querySelector('input[name=email]')?.value.trim()??authEmail;
    const info=await api('/recovery-mode');
    delivery=info.mode;
    resetAuth('forgot');
    $('forgot')?.elements.email.focus();
  },
  account(){
    show('會員帳戶',`<div class="product"><h3>${esc(user.name)}</h3><p>${esc(user.email)}</p></div>
      <p class="muted">此帳戶只用於本站，未連結任何購物平台。</p>
      ${v.googleAccount(googleEnabled,googleLinked)}${uBtn('logout','登出','','btn full')}`);
  },
  async logout(){
    await api('/logout',{});
    authEmail='';
    history.replaceState(null,'','#/');
    resetAuth();
  },
  close,
  async confirm(){if(confirmAction)await confirmAction();},
  new(){
    show('建立群組',`<form id="new"><label>群組名稱<input name="name" required maxlength="40" placeholder="例如 日用品互助社"></label>
      <label>配對方式<select name="mode"><option value="points">分潤價值配對</option><option value="rotate">純輪值</option></select></label>
      <p class="help">同一群組的蝦皮與酷澎需求會共用輪值與貢獻值。群主之後可以變更配對方式。</p>${submit('建立群組')}</form>`);
  },
  join(){
    show('加入群組',`<form id="join"><label>單次邀請碼<input name="code" maxlength="128" required autocomplete="off" placeholder="貼上群主分享的邀請碼"></label><p class="help">加入後，其他成員能看見你的暱稱與接案狀態。</p>${submit('加入群組')}</form>`);
  },
  async demo(){
    const {id}=await api('/groups',{demo:true});
    await go(atGroup(id));
    toast('示範群已建立。先新增一筆需求，虛擬成員會自動推薦。');
  },
  manage(){show('群組設定',v.settings(data));},
  async invite(){
    const i=await api(endPoint('invites'),{});
    await refresh();
    show('邀請新成員',`<p class="muted">分享以下邀請碼給一位朋友。對方註冊後，在「我的群組」選擇「加入群組」。</p>
    <label class="code">單次邀請碼<input id="code" readonly value="${esc(i.code)}"></label>
    <p class="help">編號 ${i.id.slice(0,6)} · ${v.stamp(i.expiresAt)} 到期。完整代碼只顯示一次。</p>
    ${uBtn('copy','複製邀請碼','','btn main full')}${uBtn('revoke','撤銷這份邀請',i.id,'link danger full')}`);
    $('code').select();
  },
  async copy(){
    $('code').select();
    try{await navigator.clipboard.writeText($('code').value);this.textContent='已複製';}
    catch{this.textContent='請按 Ctrl+C 或長按複製';}
  },
  async revoke(id){await change('invites/'+id+'/revoke',{},'邀請已撤銷。');},
  leave(){ask('退出群組','退出後需由群主重新邀請才能加入。','確認退出',async()=>{
    await api(endPoint('leave'),{});await go('#/');toast('已退出群組。');
  });},
  remove(id){
    const m=data.members.find(m=>m.id===id);
    ask('移除群組成員','要將 '+m.name+' 移出群組嗎？移除後對方無法繼續查看群組。','確認移除',()=>change('members/'+id+'/remove',{},'已移除成員。'));
  },
  mode(){
    const mode=data.group.mode==='rotate'?'points':'rotate';
    ask('變更配對方式','切換為「'+v.rules[mode]+'」後，原有貢獻值會保留。已交付的需求依交付當時規則核對。','確認切換',()=>change('mode',{mode},'已切換為'+v.rules[mode]+'。'));
  },
  async toggle(){
    const active=!data.group.active;
    const action=()=>change('active',{active},active?'已恢復接受推薦任務。':'已暫停接案。');
    if(!active && data.tasks.some(r=>r.status==='assigned'))ask('暫停接案','目前待處理的任務將轉派給其他人。','暫停並轉派',action);
    else await action();
  },
  rules(){
    show('分潤價值配對規則',`<div class="explain"><h3>輪到誰推薦？</h3><p>略過本人和暫停接案者。先找可用貢獻值足夠且最接近預估分潤的群友。沒有人足額時選可用值最高者。同分時等最久的人優先，每第 3 次交付也按輪序，新手可參加。</p>
      <h3>貢獻值如何結算？</h3><p>交付後先保留預估分潤。模擬核准時以實付金額的 5% 結算，每 1 元分潤讓買家加 1 點、推薦人扣 1 點，輪值保留場也適用。未成交或無法確認買家就解除保留。退貨時雙方全額沖回。餘額可為負，無須付款，點數不能換現金。</p>
      <h3>兩個平台，怎麼排隊？</h3><p>蝦皮與酷澎共用這個群組的貢獻值和順序。不同群組獨立計算。每次成功交付後排回隊尾，純輪值不計分。</p>
      <h3>沒人回覆怎麼辦？</h3><p>每群同時處理一筆配對，每人有 2 分鐘回覆。逾時或婉拒就改派，最多找 3 人。無人可接時可再提出需求。</p></div>`);
  },
  compose(){compose();},
  again(id){compose(data.requests.find(r=>r.id===id));},
  sample(){
    show('模擬成員提需求',`<form id="sample">${v.platformSelector('coupang')}${v.priceInput(200)}<p class="help">由示範群的虛擬成員提出購物需求。系統會照目前的輪序和分潤價值配對，可能由你或其他成員推薦。</p>${submit('模擬提需求')}</form>`);
    $('sample').dataset.key=uid();
  },
  detail(id){
    const r=[...data.requests,...data.tasks].find(row=>row.id===id);
    if(r.providerId===user.id && r.status==='assigned')return taskPanel(r);
    const link=r.link && r.buyerId===user.id ? `<a class="btn main full" href="${r.link}" data-open>查看模擬訂單</a>`:'';
    show('商品需求',v.product(r)+`<p class="muted">提出時間　${v.stamp(r.createdAt)}</p>`+link);
  },
  task(id){taskPanel(data.tasks.find(t=>String(t.assignmentId)===id));},
  async deliver(id){await change('tasks/'+id+'/deliver',{},'模擬連結已交付。','tasks');},
  async decline(id){await change('tasks/'+id+'/decline',{},'已婉拒這筆任務，未扣分。','tasks');},
  cancel(id){ask('取消需求','取消後，這一筆需求將停止配對。','確認取消',()=>change('requests/'+id+'/cancel',{},'已取消需求。'));},
  async outcome(outcome){
    const id=checkoutId, body={outcome};
    const input=modal.querySelector('[name=paid]');
    if(outcome==='confirmed' && input){
      if(!input.reportValidity())return;
      body.paid=input.valueAsNumber;
    }
    await change('requests/'+id+'/outcome',body,null,'requests');
    const earned=data.events.find(e=>e.id===id&&e.kind==='earn');
    toast(earned?'模擬核准成功，貢獻值 +'+v.fmt(earned.delta)+' 點。':'模擬訂單已結案，貢獻值不變。');
  },
  refund(id){ask('模擬退貨','依原交易沖回貢獻值。新制會扣回買家所得並返還推薦人扣點，純輪值不計點。','確認退貨',()=>change('requests/'+id+'/outcome',{outcome:'reversed'},'已模擬退貨，請查看貢獻明細。','requests'));}
};

document.addEventListener('click',e=>{
  const btn=e.target.closest('[data-action]');
  if(btn)return run(()=>actions[btn.dataset.action].call(btn,btn.dataset.id),btn);
  const link=e.target.closest('a[href*="/mock/"]');
  if(link && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && data){
    e.preventDefault();
    if(busy)return;
    // 直接顯示已取得的本人成交資料，不讓背景輪詢延後或取代開啟訂單的動作。
    ++version;
    if(modal.open)close();
    history.pushState(null,'',link.hash);
    openOrder(link.hash.split('/').pop());
  }
});
document.addEventListener('submit',e=>{
  e.preventDefault();
  const form=e.target, body=Object.fromEntries(new FormData(form));
  if(form.id==='sample'||form.id==='compose')body.price=form.elements.price.valueAsNumber;
  run(async()=>{
    switch(form.id){
      case 'auth': {
        const profile=await api('/'+form.dataset.kind,body);
        authEmail='';
        user=profile.user;
        await refresh();
        break;
      }
      case 'forgot': {
        await api('/forgot-password',body);
        authEmail=body.email.trim();
        resetAuth('sent');
        break;
      }
      case 'reset': {
        if(body.password!==body.confirmPassword){
          form.querySelector('.error').textContent='兩次輸入的新密碼不一致，請重新確認。';
          form.elements.confirmPassword.focus();
          return;
        }
        try {
          await api('/reset-password',{...body,token:resetToken});
        } catch (e) {
          if(e.status===400 && e.message.includes('重設連結')){resetAuth('invalid');return;}
          throw e;
        }
        resetAuth('changed');
        $('auth').elements.email.focus();
        break;
      }
      case 'new':
      case 'join': {
        const {id}=await api(form.id==='new'?'/groups':'/join',body);
        await go(atGroup(id));
        toast(form.id==='new'?'群組已建立。可以邀請朋友加入了。':'你已加入群組。');
        break;
      }
      case 'sample': {
        const result=await change('sample',body,null,'tasks',form.dataset.key);
        const task=data.tasks.find(t=>t.id===result.id);
        toast(task?'虛擬成員提出一筆需求，輪到你推薦了。':'需求已送出，交由其他成員處理或等候配對。');
        break;
      }
      case 'compose': {
        const sent=await change('requests',body,null,'requests',form.dataset.key);
        const row=data.requests.find(r=>r.id===sent.id);
        toast(({unmatched:'目前無人可接。待其他成員加入後可重新提出。',delivered:'已收到推薦，開啟模擬連結即可核對。',assigned:'已配對，正在等候推薦人回覆。'})[row?.status]||'已加入配對佇列。');
        break;
      }
    }
  },e.submitter);
});
window.addEventListener('hashchange',()=>{
  if(modal.open)close();
  refresh().catch(handle);
});
setInterval(clocks,1000);
setInterval(async()=>{
  if(busy||document.hidden||modal.open||!user)return;
  try{
    await refresh();
    if(!connected)toast('連線已恢復。');
    connected=true;
  } catch(e){
    if(connected)handle(e);
    connected=false;
  }
},4500);
refresh().catch(e=>{
  app.innerHTML='<div class="loading">無法載入網站，請確認服務已啟動後重新整理。</div>';
  handle(e);
});
