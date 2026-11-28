import {finances,receipts} from './admin-finance.mjs';
import {operations,retention,reviews} from './admin-hub.mjs';
const contacts=`WITH activity AS (
  SELECT contact_email,min(sent_at) AS first_contact,max(sent_at) AS last_contact,
    max(sent_at) FILTER(WHERE direction='received' AND NOT automatic) AS replied,
    max(sent_at) FILTER(WHERE direction='sent') AS sent,
    (array_agg(mailbox ORDER BY sent_at DESC))[1] AS mailbox
  FROM pf_crm_message GROUP BY contact_email
), customers AS (
  SELECT lower(u.email) email,c.account_id,coalesce(nullif(c.display_name,''),u.name) company,u.name,c.created_at
  FROM pf_customer c JOIN pf_user u ON c.user_id=u.id
), directory AS (
  SELECT COALESCE(p.email,c.email) email,COALESCE(p.company,c.company) company,COALESCE(p.contact_name,c.name) contact_name,
  CASE WHEN c.account_id IS NOT NULL THEN 'Customer' ELSE 'Prospect' END AS kind,
  p.location,p.phone,p.tier,p.priority,p.source,p.notes,coalesce(p.note_version,0) note_version,p.inventory_vehicle,p.listing_url,p.preview_url,p.verification_status,p.draft_subject,p.draft_body,p.demo_requested,p.cohort,p.hold_reason,coalesce(p.created_at,c.created_at) added,
  a.first_contact,a.last_contact,a.mailbox,
  CASE WHEN s.blocked OR p.hold_reason IS NOT NULL OR a.replied>=p.next_follow_up THEN NULL ELSE p.next_follow_up END AS next_follow_up,
  s.blocked suppressed, CASE WHEN s.blocked THEN 'Suppressed' WHEN EXISTS(SELECT 1 FROM pf_report_purchases pp WHERE pp.account_id=c.account_id AND NOT pp.refunded) THEN 'Converted' WHEN p.interest IS NOT NULL THEN p.interest WHEN a.replied IS NOT NULL THEN 'Replied'
  WHEN p.next_follow_up<=now() THEN 'Follow-up needed' WHEN a.sent IS NOT NULL THEN 'Sent'
  WHEN p.hold_reason IS NOT NULL THEN 'Held' WHEN p.provider_status IN ('Scheduled','Drafted') THEN p.provider_status ELSE 'New' END AS status
  FROM pf_crm_contact p FULL JOIN customers c USING(email) LEFT JOIN activity a ON a.contact_email=coalesce(p.email,c.email)
  CROSS JOIN LATERAL (SELECT EXISTS(SELECT 1 FROM pf_crm_suppression ss WHERE ss.value IN
  (coalesce(p.email,c.email),split_part(coalesce(p.email,c.email),'@',2),'@'||split_part(coalesce(p.email,c.email),'@',2))) blocked) s
) `;
export async function crmData(db,section,params=new URLSearchParams()){
  const query=(params.get('q')||'').slice(0,180);
  const page=Math.min(100000,Math.max(0,parseInt(params.get('page')||'0',10)||0));
  const status=(params.get('status')||'').slice(0,40);
  if(section==='Research') {
    const {rows}=await db.query(`SELECT b.name AS business,b.state,b.fit,b.observed_need,b.confidence,b.domain,
      coalesce((SELECT string_agg(concat_ws(', ',l.city,l.region),' / ') FROM pf_research_location l WHERE l.business_id=b.id),'Unknown') locations,
      (SELECT count(*)::int FROM pf_research_contact c WHERE c.business_id=b.id) published_contacts,
      (SELECT count(*)::int FROM pf_research_contact c WHERE c.business_id=b.id AND c.kind='email' AND c.ownership_supported
        AND c.verification='valid' AND c.verified_at>=now()-interval '7 days') verified_emails_last_7_days,
      b.discovered_source,b.disqualified_reason,b.updated_at
      FROM pf_research_business b WHERE ($1='' OR strpos(lower(concat_ws(' ',b.name,b.domain)),lower($1))>0)
      ORDER BY b.created_at DESC,b.id LIMIT 51 OFFSET $2`,[query,page*50]);
    const {rows:jobs}=await db.query('SELECT lane,status,count(*)::int jobs,sum(elapsed_ms)::bigint elapsed_ms FROM pf_research_job GROUP BY lane,status ORDER BY lane,status');
    return {rows,jobs};
  }
  if(section==='Finances')return finances(db,params);
  if(section==='Operations')return operations(db);
  if(section==='Retention')return retention(db,params);
  if(section==='Reviews')return reviews(db);
  if(section==='Contacts'||section==='Outreach'){
    const {rows}=await db.query(contacts+`SELECT * FROM directory WHERE
      ($1='' OR strpos(lower(concat_ws(' ',email,company,contact_name,location,inventory_vehicle)),lower($1))>0)
      AND ($2='' OR status=$2) AND ($3='Contacts' OR tier IS NOT NULL OR cohort IS NOT NULL) AND ($5='' OR tier=$5)
      ORDER BY last_contact DESC NULLS LAST, email LIMIT 51 OFFSET $4`,[query,status,section,page*50,(params.get('tier')||'').slice(0,1)]);
    return {rows};
  }
  if(section==='Inbox'){
    const date=params.get('date')||'';
    const box=(params.get('mailbox')||'').slice(0,320);
    if(date&&!/^\d{4}-\d\d-\d\d$/.test(date))return {rows:[]};
    const {rows}=await db.query(contacts+`SELECT m.sent_at AS date,m.mailbox,d.company,m.contact_email AS email,
      d.status,m.direction,m.subject,m.body,m.thread_id AS thread FROM pf_crm_message m JOIN directory d ON d.email=m.contact_email
      WHERE ($1='' OR strpos(lower(concat_ws(' ',d.company,m.contact_email,m.subject)),lower($1))>0)
      AND ($2='' OR m.mailbox=$2) AND ($3='' OR (m.sent_at AT TIME ZONE 'America/Los_Angeles')::date=nullif($3,'')::date)
      AND ($4='' OR d.status=$4) ORDER BY m.sent_at DESC,m.identity,m.contact_email,m.mailbox LIMIT 51 OFFSET $5`,[query,box,date,status,page*50]);
    return {rows};
  }
  if(section==='History'){
    const email=(params.get('email')||'').toLowerCase().slice(0,320);
    const {rows:[contact]}=await db.query(contacts+'SELECT * FROM directory WHERE email=$1',[email]);
    const {rows}=await db.query(`SELECT sent_at AS date,mailbox,direction,subject,body,thread_id AS thread,provider FROM pf_crm_message
      WHERE contact_email=$1 ORDER BY sent_at DESC,identity,mailbox LIMIT 51 OFFSET $2`,[email,page*50]);
    const {rows:jobs}=await db.query(`SELECT j.job_id,j.vehicle_name,j.status,j.attempt_count,j.error_code,j.updated_at,
      (SELECT count(*) FROM pf_asset a WHERE a.job_id=j.job_id AND a.kind='generated') generated_assets
      FROM pf_customer c JOIN pf_user u ON c.user_id=u.id JOIN pf_job j USING(account_id)
      WHERE lower(u.email)=$1 ORDER BY j.updated_at DESC LIMIT 50`,[email]);
    const {rows:payments}=await db.query(receipts+`SELECT r.kind,r.at AS date,r.reference,r.gross AS receipts_cents,r.sales AS sales_cents,r.refunded
      FROM receipts r JOIN pf_customer c USING(account_id) JOIN pf_user u ON c.user_id=u.id WHERE lower(u.email)=$1 ORDER BY r.at DESC LIMIT 50`,[email]);
    const {rows:support}=await db.query(`SELECT s.subject,s.message,s.status,s.updated_at FROM pf_support_request s JOIN pf_customer c USING(account_id)
      JOIN pf_user u ON c.user_id=u.id WHERE lower(u.email)=$1 ORDER BY s.updated_at DESC LIMIT 50`,[email]);
    const {rows:assets}=await db.query(`SELECT j.vehicle_name,a.asset_id,a.ordinal,a.mime_type,a.byte_size,a.qa_status,a.created_at
      FROM pf_asset a JOIN pf_job j USING(job_id) JOIN pf_customer c USING(account_id) JOIN pf_user u ON c.user_id=u.id
      WHERE lower(u.email)=$1 AND j.status='COMPLETED' AND a.kind='generated' AND a.attempt=j.attempt_count
      ORDER BY j.created_at DESC,a.ordinal LIMIT 100`,[email]);
    return {contact,rows,jobs,payments,support,assets};
  }
  if(section==='Customers & Payments'||section==='Customers'){
    const {rows}=await db.query(receipts+`SELECT lower(u.email) AS email,coalesce(nullif(c.display_name,''),u.name) AS company,c.status AS account_status,
      (SELECT round(sum(r.gross+coalesce((SELECT sum(x.amount) FROM pf_stripe_report_posting x WHERE x.kind='refund' AND x.document_id=r.reference),0))/100.0,2) FROM receipts r WHERE r.account_id=c.account_id) AS lifetime_recorded_receipts_usd,
      CASE WHEN sub.paid_until>now() THEN 'Unlimited' ELSE coalesce(plan.name,nullif(c.baseline_tier,'Unlimited'),'No active subscription') END AS plan,
      coalesce(sub.status,'—') AS subscription,CASE WHEN sub.paid_until>now() THEN 'Unlimited' ELSE bal.available::text END AS credits,
      purchase.n AS paid_checkouts,purchase.amount AS verified_checkout_usd,purchase.refunds,
      jobs.submitted,jobs.complete,jobs.failed,greatest(c.updated_at,jobs.last_job,purchase.last_paid) AS last_activity
      FROM pf_customer c JOIN pf_user u ON u.id=c.user_id LEFT JOIN pf_credit_balance bal USING(account_id)
      LEFT JOIN LATERAL (SELECT count(*) n, round(sum(v.amount_cents) FILTER(WHERE v.currency='usd')/100.0,2) AS amount,
        count(*) FILTER(WHERE v.refunded) refunds,max(v.paid_at) last_paid
        FROM pf_report_purchases v WHERE v.account_id=c.account_id) purchase ON true
      LEFT JOIN LATERAL (SELECT pl.name FROM pf_report_purchases p JOIN pf_plan pl ON pl.stripe_price_id=p.price_id
        WHERE p.account_id=c.account_id AND NOT p.refunded AND p.subscription_id IS NULL ORDER BY paid_at DESC LIMIT 1) plan ON true
      LEFT JOIN LATERAL (SELECT status, CASE WHEN status IN ('active','past_due','canceled') THEN paid_through END paid_until
        FROM pf_report_subscriptions WHERE account_id=c.account_id ORDER BY paid_through DESC NULLS LAST LIMIT 1) sub ON true
      LEFT JOIN LATERAL (SELECT count(*) submitted,count(*) FILTER(WHERE status='COMPLETED') complete,
        count(*) FILTER(WHERE status='FAILED') failed,max(updated_at) last_job FROM pf_job WHERE account_id=c.account_id) jobs ON true
      WHERE $1='' OR strpos(lower(concat_ws(' ',u.email,c.display_name,u.name)),lower($1))>0 ORDER BY u.email LIMIT 51 OFFSET $2`,[query,page*50]);
    return {rows};
  }
  const {rows:[metrics]}=await db.query(contacts+`SELECT
    count(*) FILTER(WHERE kind='Prospect' AND verification_status='valid') verified_prospects,count(*) FILTER(WHERE kind='Prospect') prospects,count(*) FILTER(WHERE kind='Prospect' AND status='New') new_leads,
    count(*) FILTER(WHERE status='Interested') interested_contacts,count(*) FILTER(WHERE next_follow_up<=now() AND status NOT IN ('Suppressed','Held')) follow_ups_due,
    count(*) FILTER(WHERE demo_requested) AS demo_requests,
    count(*) FILTER(WHERE kind='Customer' AND tier IS NOT NULL AND EXISTS (SELECT 1 FROM pf_report_purchases pp JOIN pf_customer cc USING(account_id) JOIN pf_user uu ON uu.id=cc.user_id WHERE lower(uu.email)=directory.email AND NOT pp.refunded)) AS converted_prospects,
    count(*) FILTER(WHERE tier IS NOT NULL) AS tracked_prospects,
    (SELECT count(DISTINCT identity) FROM pf_crm_message WHERE direction='sent' AND
    (sent_at AT TIME ZONE 'America/Los_Angeles')::date=(now() AT TIME ZONE 'America/Los_Angeles')::date) sent_today,
    (SELECT count(DISTINCT identity) FROM pf_crm_message WHERE direction='received' AND NOT automatic) received_messages,
    (SELECT count(*) FROM pf_customer WHERE status='active') active_customers,
    (SELECT round(sum(amount_cents)/100.0,2) FROM pf_report_purchases WHERE currency='usd') verified_checkout_usd,
    
    (SELECT count(*) FROM pf_job WHERE status IN('ACCEPTED','RETRYING','PROCESSING')) active_jobs FROM directory`);
  const {rows:sources}=await db.query('SELECT source,checked_at,completed_at,rows_read,error FROM pf_crm_sync ORDER BY source');
  const {rows:cohorts}=await db.query(`SELECT c.cohort,count(*) AS enrolled,
    count(first_send.at) AS contacted,
    count(*) FILTER(WHERE response.responded) AS real_replies,
    count(*) FILTER(WHERE response.responded AND result.positive AND result.interest_at>=first_send.at) AS positive_interest,
    count(*) FILTER(WHERE result.bounced AND result.provider_updated_at>=c.assigned_at) AS provider_bounces
    FROM pf_crm_contact c
    LEFT JOIN pf_crm_campaign_result result ON result.email=c.email AND result.campaign_id=c.campaign_id
    LEFT JOIN LATERAL (SELECT min(sent_at) AS at FROM pf_crm_message m WHERE
      m.contact_email=c.email AND m.campaign_id=c.campaign_id AND m.direction='sent'
      AND m.sent_at>=c.assigned_at) first_send ON true
    LEFT JOIN LATERAL (SELECT EXISTS(SELECT 1 FROM pf_crm_message r WHERE r.contact_email=c.email AND
      r.direction='received' AND NOT r.automatic AND r.sent_at>=first_send.at AND
      (r.campaign_id=c.campaign_id OR r.thread_id IN (SELECT sent.thread_id FROM pf_crm_message sent
      WHERE sent.campaign_id=c.campaign_id AND sent.contact_email=c.email AND sent.mailbox=r.mailbox
      AND sent.provider=r.provider AND sent.direction='sent'))) responded) response ON true
    WHERE c.campaign_id IS NOT NULL AND c.cohort IS NOT NULL GROUP BY c.cohort ORDER BY c.cohort`);
  const {rows:mailboxes}=await db.query('SELECT mailbox,aliases,verified_at FROM pf_crm_mailbox ORDER BY mailbox');
  if(section==='Settings')return {sources,mailboxes};
  const {rows:followups}=await db.query(contacts+`SELECT email,company,next_follow_up,status FROM directory
    WHERE next_follow_up<=now() AND status NOT IN ('Suppressed','Held') ORDER BY next_follow_up,email LIMIT 25`);
  const [{summary:finance,range},ops]=await Promise.all([finances(db,new URLSearchParams(),{summaryOnly:true}),operations(db,{summaryOnly:true})]);
  return {metrics,sources,cohorts,mailboxes,finance,range,ops:ops.totals,followups};
}
