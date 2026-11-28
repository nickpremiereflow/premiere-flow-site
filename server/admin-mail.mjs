import {createHash} from 'node:crypto';

export const knownMailboxes=[
  'nick@premiereflow.com','info@premiereflow.com','nick@joinpremiereflow.com',
  'nick@startpremiereflow.com','nick@trypremiereflow.com','nick@getpremiereflow.com'
];
const addressPattern=/[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z]{2,}/ig;
export const addresses=value=>[...new Set((String(value||'').match(addressPattern)||[]).map(x=>x.toLowerCase()))];
const businessDomains=new Set(knownMailboxes.map(address=>address.split('@')[1]));
export function verifiedAliases(account,sendAs){
  if(!Array.isArray(sendAs)||!sendAs.some(row=>row.isPrimary && row.sendAsEmail?.toLowerCase()===account))
    throw new Error('Wrong mailbox identity');
  return [...new Set(sendAs.filter(row=>row.verificationStatus==='accepted').map(row=>row.sendAsEmail?.toLowerCase())
    .filter(address=>address && address!==account && address===addresses(address)[0] && businessDomains.has(address.split('@')[1])))];
}
const sensitive=/reset (?:your |.* )?password|set your .*password|verification code|one.time (?:code|password)|magic link|security alert|sign.in link/i;
export function stopReply(text) {
  const ownText=String(text||'').split(/\r?\n(?:>|On .+wrote:|From:|--\s*$)/im)[0].trim();
  return /^(?:(?:please\s+)?(?:stop|unsubscribe|remove me|take me off (?:your|this) list|do not (?:email|contact) me|don.t (?:email|contact) me))\b/i.test(ownText);
}
export async function providerJson(url,options={}) {
  const response=await fetch(url,{...options,signal:AbortSignal.timeout(6500),redirect:'error'});
  if(!response.ok)throw new Error('Provider HTTP '+response.status);
  return response.json();
}
export function instantClient(env) {
  return async (resource,params={},body)=>{
    if(!env.PF_INSTANTLY_API_KEY)throw new Error('Instantly access required');
    const url=new URL('https://api.instantly.ai/api/v2/'+resource);
    for(const [key,value] of Object.entries(params))if(value!==undefined&&value!==null)url.searchParams.set(key,String(value));
    return providerJson(url,{method:body?'POST':'GET',headers:{authorization:'Bearer '+env.PF_INSTANTLY_API_KEY,'content-type':'application/json'},
      ...(body?{body:JSON.stringify(body)}:{})});
  };
}
export async function suppress(db,value,reason,pushed=false) {
  const entry=String(value||'').trim().toLowerCase();
  if(!entry || entry.length>320)return;
  await db.query(`INSERT INTO pf_crm_suppression(value,reason,pushed) VALUES($1,$2,$3)
    ON CONFLICT(value) DO UPDATE SET pushed=pf_crm_suppression.pushed OR excluded.pushed`,[entry,reason,pushed]);
}
export async function upsertLead(db,row,expectedCampaign) {
  if(expectedCampaign && row.campaign!==expectedCampaign)return;
  const email=addresses(row.email)[0];
  if(!email || knownMailboxes.includes(email))return;
  const interest=[1,2,3,4].includes(row.lt_interest_status)?'Interested':row.lt_interest_status===-1?'Not interested':null;
  const state=row.status===-1?'Bounced':row.status===-2?'Unsubscribed':null;
  await db.query(`INSERT INTO pf_crm_contact(email,company,contact_name,phone,source,provider_status,interest,created_at)
    VALUES($1,$2,$3,$4,'Instantly',$5,$6,coalesce($7::timestamptz,now()))
    ON CONFLICT(email) DO UPDATE SET company=coalesce(nullif(excluded.company,''),pf_crm_contact.company),
    contact_name=coalesce(nullif(excluded.contact_name,''),pf_crm_contact.contact_name),
    phone=coalesce(excluded.phone,pf_crm_contact.phone),provider_status=coalesce(excluded.provider_status,pf_crm_contact.provider_status),
    interest=coalesce(excluded.interest,pf_crm_contact.interest),created_at=least(pf_crm_contact.created_at,excluded.created_at)`,
    [email,row.company_name||null,[row.first_name,row.last_name].filter(Boolean).join(' '),row.phone||null,state,interest,row.timestamp_created||null]);
  if(expectedCampaign && row.timestamp_updated){
    await db.query(`INSERT INTO pf_crm_campaign_result(campaign_id,email,provider_updated_at,interest_at,positive,bounced)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(campaign_id,email) DO UPDATE SET
      provider_updated_at=excluded.provider_updated_at,interest_at=excluded.interest_at,
      positive=excluded.positive,bounced=pf_crm_campaign_result.bounced OR excluded.bounced
      WHERE pf_crm_campaign_result.provider_updated_at<=excluded.provider_updated_at`,
      [expectedCampaign,email,row.timestamp_updated,row.timestamp_last_interest_change||null,interest==='Interested',state==='Bounced']);
  }
  if(state)await suppress(db,email,state);
}
export async function recordMessage(db,m) {
  if(!m.id || !m.at || !['sent','received'].includes(m.direction) || sensitive.test(m.subject||''))return 0;
  const owned=new Set(m.owned||knownMailboxes);
  if(!owned.has(m.mailbox))return 0;
  const recipients=addresses(m.direction==='sent'?m.to:m.from).filter(x=>!owned.has(x));
  const rfc=String(m.messageId||'').trim().replace(/^<|>$/g,'');
  const id=createHash('sha256').update(rfc?'rfc:'+rfc:m.provider+':'+m.mailbox+':'+m.id).digest('hex');
  let added=0;
  for(const email of recipients){
    // Only an existing prospect or a verified PremiereFlow customer is eligible.
    // A personal correspondent in the same Workspace inbox is never imported.
    await db.query(`INSERT INTO pf_crm_contact(email,company,contact_name,source)
      SELECT lower(u.email),c.display_name,u.name,'Customer' FROM pf_customer c JOIN pf_user u ON u.id=c.user_id
      WHERE lower(u.email)=$1 ON CONFLICT DO NOTHING`,[email]);
    const body=String(m.body||'').replace(/https?:\/\/\S+(?:token=|code=|\/reset-password\/)\S*/gi,'[private link]').slice(0,24000);
    const written=await db.query(`INSERT INTO pf_crm_message(identity,contact_email,mailbox,provider,provider_id,thread_id,direction,sent_at,subject,body,automatic,campaign_id)
      SELECT $1,email,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12 FROM pf_crm_contact WHERE email=$2
      ON CONFLICT(identity,contact_email,mailbox) DO UPDATE SET
      campaign_id=coalesce(pf_crm_message.campaign_id,excluded.campaign_id),
      body=CASE WHEN btrim(coalesce(pf_crm_message.body,''))='' THEN excluded.body ELSE pf_crm_message.body END
      WHERE (pf_crm_message.campaign_id IS NULL AND excluded.campaign_id IS NOT NULL)
      OR (btrim(coalesce(pf_crm_message.body,''))='' AND btrim(excluded.body)<>'')
      RETURNING contact_email`,[id,email,m.mailbox,m.provider,m.id,m.thread||null,m.direction,m.at,
      String(m.subject||'').slice(0,500),body,!!m.automatic,m.campaign||null]);
    added+=written.rowCount;
    if(written.rowCount && m.direction==='received'&&!m.automatic&&stopReply(body))await suppress(db,email,'Requested opt-out');
  }
  return added;
}
function plainPart(part) {
  if(part?.mimeType==='text/plain'&&part.body?.data)return Buffer.from(part.body.data,'base64url').toString('utf8');
  return (part?.parts||[]).map(plainPart).filter(Boolean).join('\n');
}
export function gmailMessage(message,account,aliases) {
  const labels=message.labelIds||[];
  if(labels.some(x=>['DRAFT','SPAM','TRASH','CHAT'].includes(x)))return null;
  const headers=new Map((message.payload?.headers||[]).map(h=>[h.name.toLowerCase(),h.value]));
  const from=headers.get('from'),to=[headers.get('to'),headers.get('cc')].filter(Boolean).join(',');
  const owned=[account,...aliases];
  const outgoing=labels.includes('SENT');
  const actualMailbox=addresses(outgoing?from:to).find(x=>owned.includes(x));
  if((outgoing&&!actualMailbox)||!message.internalDate)return null;
  return {provider:'gmail',id:message.id,thread:message.threadId,messageId:headers.get('message-id'),mailbox:actualMailbox||account,
    direction:outgoing?'sent':'received',from,to,at:new Date(Number(message.internalDate)).toISOString(),subject:headers.get('subject'),
    automatic:!!headers.get('auto-submitted')&&headers.get('auto-submitted')!=='no',body:plainPart(message.payload)||message.snippet||''};
}
export async function gmailPage(env,account,config,cursor,db) {
  if(!config?.refreshToken)throw new Error('Gmail consent required');
  const tokens=await providerJson('https://oauth2.googleapis.com/token',{method:'POST',body:new URLSearchParams({
    client_id:env.PF_ADMIN_GOOGLE_CLIENT_ID,client_secret:env.PF_ADMIN_GOOGLE_CLIENT_SECRET,refresh_token:config.refreshToken,grant_type:'refresh_token'})});
  const headers={authorization:'Bearer '+tokens.access_token};
  const base='https://gmail.googleapis.com/gmail/v1/users/me/';
  const profile=await providerJson(base+'profile',{headers});
  if(profile.emailAddress?.toLowerCase()!==account)throw new Error('Wrong mailbox identity');
  const settings=await providerJson(base+'settings/sendAs',{headers});
  const aliases=verifiedAliases(account,settings.sendAs);
  const url=new URL(base+'messages');
  url.searchParams.set('maxResults','8');
  // A fixed upper bound makes each backfill stable. Later passes overlap by one second.
  const state=cursor?JSON.parse(cursor):{};
  const until=state.until||Math.floor(Date.now()/1000);
  url.searchParams.set('q', ['-in:spam','-in:trash','-in:drafts','before:'+(until+1),state.since?'after:'+Math.max(0,state.since-1):''].filter(Boolean).join(' '));
  if(state.page)url.searchParams.set('pageToken',state.page);
  const page=await providerJson(url,{headers});
  // Read headers first. Fetch message bodies only for known prospects and customers.
  const meta=new URLSearchParams({format:'metadata'});
  for(const name of ['From','To','Cc','Subject'])meta.append('metadataHeaders',name);
  const messageURL=id=>base+'messages/'+encodeURIComponent(id);
  const items=await Promise.all((page.messages||[]).map(async m=>{
    const raw=await providerJson(messageURL(m.id)+'?'+meta,{headers});
    return gmailMessage(raw,account,aliases);
  }));
  const candidateRecipients=m=>addresses(m.direction==='sent'?m.to:m.from);
  const business=items.filter(m=>m && !sensitive.test(m.subject||''));
  const candidates=[...new Set(business.flatMap(candidateRecipients))];
  const {rows:contacts}=await db.query(`SELECT email FROM pf_crm_contact WHERE email=ANY($1::text[])
    UNION SELECT lower(u.email) FROM pf_user u JOIN pf_customer c ON c.user_id=u.id WHERE lower(u.email)=ANY($1::text[])`,[candidates]);
  const eligible=new Set(contacts.map(row=>row.email));
  const messages=await Promise.all(business.filter(m=>candidateRecipients(m).some(e=>eligible.has(e)))
    .map(m=>providerJson(messageURL(m.id)+'?format=full',{headers})));
  const next=page.nextPageToken?{...state,until,page:page.nextPageToken}:{since:until};
  return {rows:messages.map(m=>gmailMessage(m,account,aliases)).filter(Boolean),mailbox:account,aliases,
    cursor:JSON.stringify(next),complete:!page.nextPageToken};
}
