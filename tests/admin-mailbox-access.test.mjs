import test from 'node:test';
import assert from 'node:assert/strict';
import {mailboxAccess,openGrant} from '../server/admin-mailbox-access.mjs';
import {cookieNames,random} from '../server/admin-login.mjs';
import {createAdmin} from '../server/admin.mjs';

const origin='https://www.premiereflow.com';
const mailbox='nick@joinpremiereflow.com';
const env={BETTER_AUTH_SECRET:'temporary-fixture'.repeat(3),PF_ADMIN_GOOGLE_CLIENT_ID:'test-client',
  PF_ADMIN_GOOGLE_CLIENT_SECRET:'test-client-fixture'};
function consentDB(){
  const states=new Map(), stored=new Map();
  const db={
    async query(sql,args=[]){
      if(sql.includes('INSERT INTO pf_crm_mail_consent'))states.set(args[0],args);
      if(sql.includes('RETURNING mailbox,verifier')){
        const row=states.get(args[0]);
        if(!row || row[1]!==args[1])return {rows:[]};
        states.delete(args[0]);return {rows:[{mailbox:row[2],verifier:row[3]}]};
      }
      if(sql.includes('INSERT INTO pf_crm_mail_grant'))stored.set(args[0],args[1]);
      return {rows:[]};
    },release(){}
  };
  return {...db,stored,connect:async()=>db};
}
const consentRequest=(session,box)=>new Request(origin+'/admin/connect-mailbox',{method:'POST',
  headers:{origin,cookie:cookieNames.session+'='+session},body:new URLSearchParams({mailbox:box})});

test('connecting a mailbox requires a current owner session',async()=>{
  const admin=createAdmin({db:consentDB(),env,login:{authenticated:async()=>false}});
  assert.equal((await admin(consentRequest(random(),mailbox))).status,401);
  assert.equal((await admin(new Request(origin+'/admin/mailbox-callback'))).status,401);
});

test('read-only mailbox consent binds the owner session, business account and encrypted grant',async t=>{
  const db=consentDB(),access=mailboxAccess(db,env,origin),session=random();
  assert.equal((await access.start(consentRequest(session,'personal@example.test'))).status,403);
  const start=async()=>{
    const response=await access.start(consentRequest(session,mailbox));
    const auth=new URL(response.headers.get('location'));
    assert.equal(auth.searchParams.get('scope'),'https://www.googleapis.com/auth/gmail.readonly');
    assert.equal(auth.searchParams.get('login_hint'),mailbox);
    assert.equal(auth.searchParams.get('code_challenge_method'),'S256');
    const state=auth.searchParams.get('state');
    return (token=session)=>new Request(origin+'/admin/mailbox-callback?code=demo&state='+state,
      {headers:{cookie:cookieNames.session+'='+token+'; __Host-pf-mail-consent='+state}});
  };
  let identity=mailbox;
  t.mock.method(globalThis,'fetch',async input=>{
    const path=new URL(input).pathname;
    if(path==='/token')return Response.json({access_token:'fixture',refresh_token:'fixture-refresh',
      scope:'https://www.googleapis.com/auth/gmail.readonly'});
    if(path.endsWith('/profile'))return Response.json({emailAddress:identity});
    if(path.endsWith('/settings/sendAs'))return Response.json({sendAs:[{isPrimary:true,sendAsEmail:mailbox}]});
    throw new Error('Unexpected request');
  });
  const callback=await start();
  assert.equal((await access.finish(callback(random()))).status,403);
  identity='unapproved@example.test';
  assert.equal((await access.finish(callback())).status,403);
  assert.equal(db.stored.size,0);
  identity=mailbox;
  const good=await start();
  assert.equal((await access.finish(good())).status,303);
  assert.equal((await access.finish(good())).status,403);
  const sealed=db.stored.get(mailbox);
  assert.ok(sealed && !sealed.includes('fixture-refresh'));
  assert.equal(openGrant(env,mailbox,sealed),'fixture-refresh');
  assert.throws(()=>openGrant(env,'info@premiereflow.com',sealed));
});
