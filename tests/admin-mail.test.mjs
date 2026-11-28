import test from 'node:test';
import assert from 'node:assert/strict';
import {gmailPage,verifiedAliases} from '../server/admin-mail.mjs';

const account='nick@premiereflow.com';
const aliases=[
  {sendAsEmail:account,isPrimary:true},
  {sendAsEmail:'info@premiereflow.com',verificationStatus:'accepted'},
  {sendAsEmail:'other@premiereflow.com',verificationStatus:'pending'},
  {sendAsEmail:'unrelated@example.test',verificationStatus:'accepted'}
];

test('only accepted business aliases belong to the verified Gmail account',()=>{
  assert.deepEqual(verifiedAliases(account,aliases),['info@premiereflow.com']);
  assert.throws(()=>verifiedAliases('info@premiereflow.com',aliases),/Wrong mailbox/);
});

test('Gmail imports an eligible alias reply without reading unrelated or credential-email bodies',async t=>{
  const reads=[];
  const messages={
    dealer:['dealer@example.test','Photo question'],
    unrelated:['other@example.test','Lunch'],
    setup:['dealer@example.test','Set your PremiereFlow password']
  };
  t.mock.method(globalThis,'fetch',async input=>{
    const url=new URL(input);
    if(url.hostname==='oauth2.googleapis.com')return Response.json({access_token:'test-token'});
    if(url.pathname.endsWith('/profile'))return Response.json({emailAddress:account});
    if(url.pathname.endsWith('/settings/sendAs'))return Response.json({sendAs:aliases});
    if(url.pathname.endsWith('/messages'))return Response.json({messages:Object.keys(messages).map(id=>({id}))});
    const id=url.pathname.split('/').pop();
    const [from,subject]=messages[id];
    const full=url.searchParams.get('format')==='full';
    if(full)reads.push(id);
    const payload={headers:Object.entries({From:from,To:'info@premiereflow.com',Subject:subject}).map(([name,value])=>({name,value}))};
    if(full)Object.assign(payload,{mimeType:'text/plain',body:{data:Buffer.from('Yes, use the lead shot.').toString('base64url')}});
    return Response.json({id,threadId:id,internalDate:'1794938400000',labelIds:['INBOX'],payload});
  });
  const db={query:async()=>({rows:[{email:'dealer@example.test'}]})};
  const result=await gmailPage({},account,{refreshToken:'fixture'},null,db);
  assert.deepEqual(reads,['dealer']);
  assert.equal(result.rows.length,1);
  assert.equal(result.rows[0].mailbox,'info@premiereflow.com');
  assert.equal(result.rows[0].direction,'received');
  assert.equal(result.rows[0].body,'Yes, use the lead shot.');
  assert.deepEqual(result.aliases,['info@premiereflow.com']);
});
