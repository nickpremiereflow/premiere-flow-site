import {createCipheriv,createDecipheriv,hkdfSync,randomBytes} from 'node:crypto';
import {cookie,cookieNames,hash,random,readCookie,redirect} from './admin-login.mjs';
import {knownMailboxes,providerJson,verifiedAliases} from './admin-mail.mjs';
import {transaction} from './database.mjs';

const stateCookie='__Host-pf-mail-consent';
const gmailRead='https://www.googleapis.com/auth/gmail.readonly';
function key(env){
  if(!env.BETTER_AUTH_SECRET || env.BETTER_AUTH_SECRET.length<32)throw new Error('Mailbox connection unavailable');
  return hkdfSync('sha256',env.BETTER_AUTH_SECRET,'PremiereFlow','private CRM mailbox grants v1',32);
}
function protect(env,mailbox,value){
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key(env),iv);
  cipher.setAAD(Buffer.from(mailbox));
  const ciphertext=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
  return [iv,cipher.getAuthTag(),ciphertext].map(x=>x.toString('base64url')).join('.');
}
export function openGrant(env,mailbox,value){
  const [iv,tag,ciphertext]=value.split('.').map(x=>Buffer.from(x,'base64url'));
  const decipher=createDecipheriv('aes-256-gcm',key(env),iv);
  decipher.setAAD(Buffer.from(mailbox));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext),decipher.final()]).toString('utf8');
}
export function mailboxAccess(db,env,origin){
  const callback=origin+'/admin/mailbox-callback';
  return {
    async start(request){
      const mailbox=String((await request.formData()).get('mailbox')||'').trim().toLowerCase();
      const session=readCookie(request,cookieNames.session);
      if(!knownMailboxes.includes(mailbox)||!session)return new Response('Unknown business account.',{status:403});
      key(env);
      const state=random(),verifier=random();
      await db.query('DELETE FROM pf_crm_mail_consent WHERE expires_at<=now()');
      await db.query(`INSERT INTO pf_crm_mail_consent(state_hash,session_hash,mailbox,verifier,expires_at)
        VALUES($1,$2,$3,$4,now()+interval '10 minutes')`,[hash(state),hash(session),mailbox,verifier]);
      const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');
      url.search=new URLSearchParams({client_id:env.PF_ADMIN_GOOGLE_CLIENT_ID,redirect_uri:callback,
        state,scope:gmailRead,response_type:'code',access_type:'offline',prompt:'consent select_account',
        login_hint:mailbox,code_challenge:hash(verifier),code_challenge_method:'S256'}).toString();
      return redirect(url.toString(),[cookie(stateCookie,state,600)]);
    },
    async finish(request){
      const url=new URL(request.url);
      const state=readCookie(request,stateCookie),session=readCookie(request,cookieNames.session);
      if(!session||!state||state!==url.searchParams.get('state'))return new Response('Mailbox approval expired.',{status:403});
      const {rows:[attempt]}=await db.query(`DELETE FROM pf_crm_mail_consent WHERE
        state_hash=$1 AND session_hash=$2 AND expires_at>now() RETURNING mailbox,verifier`,[hash(state),hash(session)]);
      if(!attempt || !url.searchParams.get('code'))return new Response('Mailbox approval could not be completed.',{status:403});
      const tokens=await providerJson('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({
        grant_type:'authorization_code',code:url.searchParams.get('code'),client_id:env.PF_ADMIN_GOOGLE_CLIENT_ID,
        client_secret:env.PF_ADMIN_GOOGLE_CLIENT_SECRET,redirect_uri:callback,code_verifier:attempt.verifier})});
      if(tokens.scope!==gmailRead || !tokens.refresh_token || !tokens.access_token)
        return new Response('Read-only Gmail approval required.',{status:403});
      const headers={authorization:'Bearer '+tokens.access_token};
      const base='https://gmail.googleapis.com/gmail/v1/users/me/';
      const profile=await providerJson(base+'profile',{headers});
      if(profile.emailAddress?.toLowerCase()!==attempt.mailbox)return new Response('Choose the requested business mailbox.',{status:403});
      const settings=await providerJson(base+'settings/sendAs',{headers});
      const aliases=verifiedAliases(attempt.mailbox,settings.sendAs);
      await transaction(db,async c=>{
        await c.query(`INSERT INTO pf_crm_mail_grant(mailbox,protected_token,connected_at) VALUES($1,$2,now())
          ON CONFLICT(mailbox) DO UPDATE SET protected_token=excluded.protected_token,connected_at=now()`,
          [attempt.mailbox,protect(env,attempt.mailbox,tokens.refresh_token)]);
        await c.query(`INSERT INTO pf_crm_mailbox(mailbox,aliases,verified_at) VALUES($1,$2,now())
          ON CONFLICT(mailbox) DO UPDATE SET aliases=excluded.aliases,verified_at=excluded.verified_at`,[attempt.mailbox,aliases]);
      });
      return redirect('/admin',[cookie(stateCookie,'',0)]);
    }
  };
}
