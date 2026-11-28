import { randomBytes, createHash } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { transaction } from './database.mjs';

export const owner = 'nick@premiereflow.com';
export const cookieNames = { state: '__Host-pf-admin-state', session: '__Host-pf-admin-session' };
const googleKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
export const random = () => randomBytes(32).toString('base64url');
export const hash = value => createHash('sha256').update(value).digest('base64url');
export const cookie = (name, value, age) => name+'='+value+'; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age='+age;
export function readCookie(request,name) {
  const matches=(request.headers.get('cookie')||'').split(';').map(x=>x.trim()).filter(x=>x.startsWith(name+'='));
  if(matches.length!==1)return '';
  const value=matches[0].slice(name.length+1);
  return /^[a-zA-Z0-9_-]{43}$/.test(value)?value:'';
}
export function authorizedIdentity(claims,nonce) {
  return claims.email === owner && claims.email_verified === true && claims.hd === 'premiereflow.com'
    && typeof claims.sub === 'string' && claims.sub.length > 0 && claims.nonce === nonce;
}
export function redirect(location, cookies=[]) {
  const headers=new Headers({location});
  for(const value of cookies)headers.append('set-cookie',value);
  return new Response(null,{status:303,headers});
}
export function adminLogin(db,env,origin) {
  const callback=origin+'/admin/callback';
  const client=env.PF_ADMIN_GOOGLE_CLIENT_ID;
  const secret=env.PF_ADMIN_GOOGLE_CLIENT_SECRET;
  return {
    async start() {
      if(!client || !secret)return new Response('Google sign-in is awaiting configuration.',{status:503});
      const state=random(), verifier=random(), nonce=random();
      await db.query("DELETE FROM pf_admin_login WHERE expires_at<=now()");
      await db.query("INSERT INTO pf_admin_login VALUES ($1,$2,$3,now()+interval '10 minutes')",[hash(state),verifier,nonce]);
      const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');
      url.search=new URLSearchParams({client_id:client,redirect_uri:callback,response_type:'code',scope:'openid email',
        state,nonce,code_challenge:hash(verifier),code_challenge_method:'S256',login_hint:owner,prompt:'select_account'}).toString();
      return redirect(url.toString(),[cookie(cookieNames.state,state,600)]);
    },
    async finish(request) {
      const query=new URL(request.url).searchParams;
      const state=readCookie(request,cookieNames.state);
      if(!state || query.get('state')!==state || !query.get('code') || !client || !secret)return new Response('Sign-in expired.',{status:403});
      const {rows:[attempt]}=await db.query('DELETE FROM pf_admin_login WHERE state_hash=$1 AND expires_at>now() RETURNING verifier,nonce',[hash(state)]);
      if(!attempt)return new Response('Sign-in expired.',{status:403});
      const reply=await fetch('https://oauth2.googleapis.com/token',{method:'POST',signal:AbortSignal.timeout(8000),
        body:new URLSearchParams({grant_type:'authorization_code',code:query.get('code'),client_id:client,client_secret:secret,
          redirect_uri:callback,code_verifier:attempt.verifier})});
      if(!reply.ok)return new Response('Sign-in could not be verified.',{status:403});
      const result=await reply.json();
      const {payload}=await jwtVerify(result.id_token,googleKeys,{issuer:['https://accounts.google.com','accounts.google.com'],
        audience:client,algorithms:['RS256'],requiredClaims:['exp','iat','sub']});
      if(!authorizedIdentity(payload,attempt.nonce)||(payload.azp && payload.azp!==client))return new Response('Access denied.',{status:403});
      const token=random();
      const created=await transaction(db,async c=>{
        await c.query('INSERT INTO pf_admin_identity VALUES ($1,$2) ON CONFLICT DO NOTHING',[owner,payload.sub]);
        const session=await c.query("INSERT INTO pf_admin_session SELECT $1,email,now()+interval '4 hours' FROM pf_admin_identity WHERE email=$2 AND google_sub=$3 RETURNING email",[hash(token),owner,payload.sub]);
        await c.query('DELETE FROM pf_admin_session WHERE expires_at<=now()');
        return session.rowCount===1;
      });
      if(!created)return new Response('Access denied.',{status:403});
      return redirect(new URL('/admin',origin).href,[cookie(cookieNames.state,'',0),cookie(cookieNames.session,token,14400)]);
    },
    async authenticated(request) {
      const token=readCookie(request,cookieNames.session);
      if(!token)return false;
      return (await db.query('SELECT 1 FROM pf_admin_session WHERE token_hash=$1 AND email=$2 AND expires_at>now()',[hash(token),owner])).rowCount===1;
    },
    async logout(request) {
      const token=readCookie(request,cookieNames.session);
      if(token)await db.query('DELETE FROM pf_admin_session WHERE token_hash=$1',[hash(token)]);
      return redirect(new URL('/admin',origin).href,[cookie(cookieNames.session,'',0)]);
    }
  };
}
