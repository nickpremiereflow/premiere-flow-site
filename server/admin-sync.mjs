import {providerBody} from './provider-message-body.mjs';
import {stripeStreams} from './admin-stripe-ledger.mjs';
import {openGrant} from './admin-mailbox-access.mjs';
import {addresses, gmailPage, instantClient, knownMailboxes, recordMessage, suppress, upsertLead} from './admin-mail.mjs';

const readPage=(r)=>{if(!Array.isArray(r?.items))throw new Error('Unexpected provider response');return {rows:r.items,cursor:r.next_starting_after||null,complete:!r.next_starting_after}};
const allowedDomains=new Set(knownMailboxes.map(x=>x.split('@')[1]));
export function mailboxConfig(env){
  const configs=JSON.parse(env.PF_CRM_GMAIL_CONNECTIONS||'{}');
  const all=new Set(knownMailboxes);
  for(const [mailbox,config] of Object.entries(configs)){
    for(const address of [mailbox,...(config.aliases||[])]){
      if(address!==addresses(address)[0]||!allowedDomains.has(address.split('@')[1]))throw new Error('Invalid business mailbox configuration');
      all.add(address);
    }
  }
  return {configs,owned:[...all]};
}
async function streamDefinitions(env,db) {
  const call=instantClient(env);
  const {configs,owned}=mailboxConfig(env);
  const {rows:grants}=await db.query('SELECT mailbox,protected_token FROM pf_crm_mail_grant');
  for(const grant of grants){
    if(knownMailboxes.includes(grant.mailbox))configs[grant.mailbox]={protectedToken:grant.protected_token};
  }
  const {rows:verifiedBoxes}=await db.query('SELECT mailbox,aliases FROM pf_crm_mailbox');
  const verified=new Set(verifiedBoxes.filter(row=>configs[row.mailbox]).flatMap(row=>row.aliases));
  for(const alias of verified)if(!owned.includes(alias))owned.push(alias);
  const streams=[];
  const campaigns=(env.PF_CRM_CAMPAIGN_IDS||'').split(',').map(x=>x.trim()).filter(Boolean);
  for(const campaign of campaigns)streams.push({name:'leads/'+campaign,
    async load(cursor){return readPage(await call('leads/list',{}, {campaign,limit:100,...(cursor?{starting_after:cursor}:{})}));},
    apply:(db,row)=>upsertLead(db,row,campaign)});
  streams.push({name:'suppression/Instantly',async load(cursor){return readPage(await call('block-lists-entries',{limit:100,starting_after:cursor}));},
    apply:(db,row)=>suppress(db,row.bl_value,'Instantly global blocklist',true)});
  for(const box of owned.filter(x=>!x.endsWith('@premiereflow.com'))){
    for(const kind of ['sent','received','manual'])streams.push({name:'instantly/'+box+'/'+kind,
      async load(cursor){return readPage(await call('emails',{limit:50,eaccount:box,email_type:kind,mode:'emode_all',latest_of_thread:false,starting_after:cursor}));},
      async apply(db,row){
        if(!row.timestamp_email || !row.message_id || String(row.eaccount).toLowerCase()!==box)return;
        if((kind==='received' && row.ue_type!==2) || (kind!=='received' && ![1,3].includes(row.ue_type)))return;
        const direction=kind==='received'?'received':'sent';
        if(direction==='sent'&&!addresses(row.from_address_email).includes(box))return;
        return recordMessage(db,{provider:'instantly',id:row.id,campaign:row.campaign_id,mailbox:box,direction,from:row.from_address_email,to:row.to_address_email_list,
          at:row.timestamp_email,thread:row.thread_id,messageId:row.message_id,subject:row.subject,body:providerBody(row.body),
          automatic:row.is_auto_reply===1,owned});
      }});
  }
  for(const box of owned.filter(b=>configs[b] || !verified.has(b)))streams.push({name:'gmail/'+box,
    load:cursor=>{
      const config=configs[box];
      const credentials=config?.protectedToken?{refreshToken:openGrant(env,box,config.protectedToken)}:config;
      return gmailPage(env,box,credentials,cursor,db);
    },
    apply:(db,row,page)=>recordMessage(db,{...row,owned:[...owned,...page.aliases]})});
  return streams;
}
async function pushStops(client,env) {
  const {rows}=await client.query('SELECT value FROM pf_crm_suppression WHERE NOT pushed ORDER BY recorded_at LIMIT 5');
  for(const {value} of rows){
    await instantClient(env)('block-lists-entries',{}, {bl_value:value});
    await client.query('UPDATE pf_crm_suppression SET pushed=true WHERE value=$1',[value]);
  }
  return rows.length;
}
export async function reconcile(db,env,{maxStreams=4}={}) {
  const client=await db.connect();
  let locked=false;
  try{
    const {rows:[lock]}=await client.query("SELECT pg_try_advisory_lock(hashtext('premiereflow.crm.sync')) AS locked");
    locked=lock.locked;
    if(!locked)return {busy:true,sources:[]};
    const streams=await streamDefinitions(env,client);
    streams.push(...await stripeStreams(client,env),
      {name:'suppression/outbox',run:()=>pushStops(client,env)});
    const {rows:prior}=await client.query('SELECT source,cursor,checked_at FROM pf_crm_sync');
    const states=new Map(prior.map(r=>[r.source,r]));
    streams.sort((a,b)=>new Date(states.get(a.name)?.checked_at||0)-new Date(states.get(b.name)?.checked_at||0));
    const results=[];
    for(const source of streams.slice(0,maxStreams)){
      const cursor=states.get(source.name)?.cursor;
      try{
        const page=source.run?null:await source.load(cursor);
        await client.query('BEGIN');
        const n=page?page.rows.length:await source.run();
        if(page?.mailbox)await client.query(`INSERT INTO pf_crm_mailbox(mailbox,aliases,verified_at) VALUES($1,$2,now())
          ON CONFLICT(mailbox) DO UPDATE SET aliases=excluded.aliases,verified_at=excluded.verified_at`,[page.mailbox,page.aliases]);
        if(page)for(const row of page.rows)await source.apply(client,row,page);
        await client.query(`INSERT INTO pf_crm_sync(source,cursor,checked_at,completed_at,rows_read)
          VALUES($1,$2,now(),CASE WHEN $4 THEN now() END,$3) ON CONFLICT(source) DO UPDATE SET
          cursor=excluded.cursor,checked_at=now(),rows_read=excluded.rows_read,error=null,
          completed_at=coalesce(excluded.completed_at,pf_crm_sync.completed_at)`,[source.name,page?.cursor||null,n,page?.complete??true]);
        await client.query('COMMIT');
        results.push({source:source.name,read:n,complete:page?.complete??true});
      }catch(err){
        await client.query('ROLLBACK');
        const reason=/^(Provider HTTP \d{3}|Wrong mailbox identity|Wrong Stripe account|Live Stripe access required|Read-only Stripe reporting access required|Gmail consent required|Instantly access required|Payment reconciliation needs review)$/.test(err.message)?err.message:'Synchronization failed';
        await client.query(`INSERT INTO pf_crm_sync(source,checked_at,error) VALUES($1,now(),$2)
          ON CONFLICT(source) DO UPDATE SET checked_at=now(),error=excluded.error`,[source.name,reason]);
        results.push({source:source.name,error:reason});
      }
    }
    return {busy:false,sources:results};
  }finally{
    try{if(locked)await client.query("SELECT pg_advisory_unlock(hashtext('premiereflow.crm.sync'))");}
    finally{client.release();}
  }
}
