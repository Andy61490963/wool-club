import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { SiteError } from './common.js';

const random = () => randomBytes(32).toString('base64url');
const sha256 = value => createHash('sha256').update(value).digest('base64url');
const ttl = 600;
const cookie = '__Host-wool_google';

// 本機未設定 Google 時仍可直接使用電子信箱登入。
export function googleProvider(env) {
  const { WOOL_GOOGLE_CLIENT_ID:clientId, WOOL_GOOGLE_CLIENT_SECRET:clientSecret, WOOL_PUBLIC_URL:origin } = env;
  if (!clientId && !clientSecret) return null;
  if (!clientId?.endsWith('.apps.googleusercontent.com') || !clientSecret ||
      !origin?.startsWith('https://') || new URL(origin).origin !== origin) {
    throw new Error('請設定 Google 網頁用戶端 ID、密鑰及本站 HTTPS 根網址（結尾不含斜線）。');
  }
  const { OAuth2Client } = createRequire(import.meta.url)('google-auth-library');
  const client = new OAuth2Client({
    clientId, clientSecret, redirectUri:origin + '/auth/google/callback'
  });
  return {
    origin,
    authorize:({state,nonce,challenge}) => client.generateAuthUrl({
      scope:['openid','email','profile'], state, nonce, prompt:'select_account',
      code_challenge:challenge, code_challenge_method:'S256'
    }),
    async verify({code,verifier,nonce}) {
      const { tokens } = await client.getToken({ code, codeVerifier:verifier });
      const ticket = await client.verifyIdToken({ idToken:tokens.id_token, audience:clientId });
      const claims = ticket.getPayload();
      if (!claims || claims.nonce !== nonce || (claims.azp && claims.azp !== clientId)) {
        throw new Error('Google 登入驗證不符');
      }
      return claims;
    }
  };
}

export function googleFlow(provider, auth, setSession) {
  // 單一執行個體。短期驗證資料只放在記憶體，重啟後須重新按登入。
  const pending = new Map();
  return async function handle(req,res,token) {
    const redirect = location => {
      res.writeHead(302, { Location:location });
      res.end();
    };
    const fail = code => redirect('/#/google/error/' + code);
    if (!provider || 'https://' + req.headers.host !== provider.origin) return fail('unavailable');
    const url = new URL(req.url, provider.origin);
    const params = url.searchParams;
    const setFlow = value => res.appendHeader('Set-Cookie', cookie+'='+value+
      '; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age='+(value ? ttl : 0));
    const now = Date.now();
    for (const [key,item] of pending) if (item.expires <= now) pending.delete(key);
    if (url.pathname === '/auth/google/start') {
      const link = params.get('link') === '1';
      const uid = auth.user(token)?.id;
      if (link && !uid) return fail('expired');
      if (!link && uid) return redirect('/#/');
      if (pending.size >= 1024) return fail('unavailable');
      const state = random(), browser = random(), verifier = random(), nonce = random();
      const location = provider.authorize({state,nonce,challenge:sha256(verifier)});
      pending.set(state,{ browser, verifier, nonce, uid, session:sha256(token), expires:now+ttl*1000 });
      setFlow(browser);
      return redirect(location);
    }
    const state = params.get('state');
    const item = pending.get(state);
    const browser = /(?:^|;\s*)__Host-wool_google=([^;]+)/.exec(req.headers.cookie || '')?.[1];
    if (!item || item.browser !== browser || item.session !== sha256(token)) return fail('expired');
    pending.delete(state);
    setFlow('');
    if (params.get('error') === 'access_denied') return fail('cancelled');
    const code = params.get('code');
    if (!code || params.has('error')) return fail('unavailable');
    try {
      const claims = await provider.verify({ code, nonce:item.nonce, verifier:item.verifier });
      if (item.uid) {
        if (auth.user(token)?.id !== item.uid) return fail('expired');
        auth.linkGoogle(item.uid,claims);
        return redirect('/#/google/linked');
      }
      const session = auth.googleLogin(claims);
      setSession(res,session.token,true);
      return redirect('/#/');
    } catch (e) {
      // OAuth 例外可能包含憑證或授權碼，禁止將例外原文寫入記錄。
      if (e instanceof SiteError) {
        if (e.status === 409) return fail(item.uid ? 'conflict' : 'existing');
        if (e.status === 400) return fail('mismatch');
        if (e.status === 403) return fail('unverified');
        if (e.status === 401) return fail('expired');
      }
      console.warn('Google 驗證未完成，請檢查登入設定及網路。');
      return fail('unavailable');
    }
  };
}
