import assert from 'node:assert/strict';
import {getDatabase} from '../server/database.mjs';
import {instantClient} from '../server/admin-mail.mjs';
import {providerBody} from '../server/provider-message-body.mjs';
if(process.env.CONTEXT==='production'){
 const db=getDatabase('crm-body-backfill');
 try{
  const campaign=process.env.PF_CRM_CAMPAIGN_IDS;
  assert.match(campaign,/^[a-f0-9-]{36}$/);
  const call=instantClient(process.env);
  const {rows:stored}=await db.query("SELECT provider_id,mailbox,contact_email FROM pf_crm_message WHERE campaign_id=$1 AND provider='instantly' AND direction='sent'",[campaign]);
  assert.ok(stored.length<=10);
  let available=0,updated=0;
  for(const mailbox of [...new Set(stored.map(r=>r.mailbox))]){
   const page=await call('emails',{eaccount:mailbox,email_type:'sent',mode:'emode_all',latest_of_thread:false,limit:50});
   assert.ok(Array.isArray(page.items));
   for(const r of stored.filter(r=>r.mailbox===mailbox)){
    const live=page.items.find(x=>x.id===r.provider_id);
    if(!live||live.campaign_id!==campaign||live.eaccount!==mailbox)continue;
    const body=providerBody(live.body);
    if(!body.trim())continue;
    available++;
    const result=await db.query("UPDATE pf_crm_message SET body=$1 WHERE provider='instantly' AND provider_id=$2 AND mailbox=$3 AND contact_email=$4 AND direction='sent' AND btrim(coalesce(body,''))=''",[body.slice(0,24000),r.provider_id,mailbox,r.contact_email]);
    updated+=result.rowCount;
   }
  }
  const {rows:[count]}=await db.query("SELECT count(*)::int AS total,count(*) FILTER(WHERE btrim(coalesce(body,''))<>'')::int AS bodies FROM pf_crm_message WHERE campaign_id=$1 AND direction='sent'",[campaign]);
  console.log('CRM provider body backfill '+JSON.stringify({providerBodies:available,updated,...count}));
 }finally{await db.end();}
}
