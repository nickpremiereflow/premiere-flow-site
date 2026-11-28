import {HttpError} from './http.mjs';
import {providers,categories,day,period,receipts} from './admin-finance.mjs';

export const feedbackKinds=['Customer feedback','Testimonial','Review','Case study','Before/after story'];
export const reviewStages=['Draft','Request sent','Response received','Approved','Permission granted','Published'];
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function textField(data,k,limit,required=false) {
  const s=String(data.get(k)||'').trim();
  if(s.length>limit || (required&&!s) || /[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(s))throw new HttpError(400,'Check the '+k.replaceAll('_',' ')+' field.');
  return s;
}
function option(value,options){if(!options.includes(value))throw new HttpError(400,'Choose one of the listed options.');return value;}
function id(value){if(!uuid.test(value||''))throw new HttpError(400,'Choose a valid record.');return value;}
function version(data){const n=String(data.get('version')||'0');if(!/^(0|[1-9]\d{0,8})$/.test(n))throw new HttpError(400,'Invalid record version.');return Number(n);}
function checkWrite(result){if(!result.rowCount)throw new HttpError(409,'This record changed or is unavailable. Reload and check it before saving.');}
export async function saveFounderRecord(db,request,path) {
  if(!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded'))throw new HttpError(415,'Use the dashboard form.');
  const reader=request.body?.getReader();if(!reader)throw new HttpError(400,'No form was submitted.');
  const chunks=[];let size=0;
  for(;;){const {value,done}=await reader.read();if(done)break;size+=value.length;if(size>20000){await reader.cancel();throw new HttpError(413,'This entry is too large.');}chunks.push(value);}
  const f=new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
  if([...f.keys()].some((k,i,a)=>a.indexOf(k)!==i))throw new HttpError(400,'Duplicate form field.');
  const revision=version(f);
  if(path==='contact'){
    const email=textField(f,'email',320,true).toLowerCase();
    const follow=f.get('follow_up')?day(f.get('follow_up')):null;
    // A paying customer may never have been a prospect. Seed only an existing owned account.
    if(revision===0)await db.query(`INSERT INTO pf_crm_contact(email,company,source)
      SELECT lower(u.email),c.display_name,'Customer registration' FROM pf_user u JOIN pf_customer c ON c.user_id=u.id
      WHERE lower(u.email)=$1 ON CONFLICT(email) DO NOTHING`,[email]);
    const updated=await db.query(`UPDATE pf_crm_contact SET notes=$2,
      next_follow_up=($3::date+time '09:00') AT TIME ZONE 'America/Los_Angeles',
      demo_requested=$4,note_version=note_version+1 WHERE email=$1 AND note_version=$5 RETURNING email`,
      [email,textField(f,'notes',4000),follow,f.get('demo')==='yes',revision]);checkWrite(updated);
    return '/admin?section=History&email='+encodeURIComponent(email);
  }
  const entry=id(f.get('entry_id'));
  if(path==='expense'){
    const provider=option(f.get('provider'),providers),category=option(f.get('category'),categories);
    const basis=option(f.get('basis'),['Paid','Estimate']),raw=f.get('amount')||'';
    if(!/^\d{1,8}(\.\d{1,2})?$/.test(raw))throw new HttpError(400,'Enter a USD amount with up to two decimal places.');
    const [dollars,fraction='']=raw.split('.'), cents=Number(dollars)*100+Number(fraction.padEnd(2,'0'));
    const args=[entry,provider,category,basis,day(f.get('date')),cents,textField(f,'reference',300,true),f.get('job_id')?id(f.get('job_id')):null];
    if(args[7]&&!(await db.query('SELECT 1 FROM pf_job WHERE job_id=$1',[args[7]])).rowCount)throw new HttpError(400,'Job ID was not found.');
    const result=revision===0
      ? await db.query(`INSERT INTO pf_founder_expense(entry_id,provider,category,basis,service_date,amount_cents,reference,job_id)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING entry_id`,args)
      : await db.query(`UPDATE pf_founder_expense SET provider=$2,category=$3,basis=$4,service_date=$5,amount_cents=$6,reference=$7,
          job_id=$8,version=version+1,updated_at=now() WHERE entry_id=$1 AND version=$9 RETURNING entry_id`,[...args,revision]);
    checkWrite(result);return '/admin?section=Finances&from='+args[4].slice(0,8)+'01&to='+args[4];
  }
  const job=id(f.get('job_id')),stage=option(f.get('stage'),reviewStages),kind=option(f.get('kind'),feedbackKinds);
  const feedback=textField(f,'feedback',6000),permission=textField(f,'permission',1600);
  if(reviewStages.indexOf(stage)>=2&&!feedback)throw new HttpError(400,'Record the actual customer feedback.');
  if(reviewStages.indexOf(stage)>=4&&!permission)throw new HttpError(400,'Record the customer’s permission and its scope.');
  const exists=await db.query(`SELECT 1 FROM pf_job j WHERE j.job_id=$1 AND j.status='COMPLETED'
    AND EXISTS(SELECT 1 FROM pf_report_purchases p WHERE p.account_id=j.account_id AND NOT p.refunded)`,[job]);
  if(!exists.rowCount)throw new HttpError(400,'Choose a completed job belonging to a verified paying customer.');
  const args=[entry,job,kind,stage,feedback,permission,day(f.get('date'))];
  const saved=revision===0?await db.query(`INSERT INTO pf_founder_feedback(entry_id,job_id,kind,stage,feedback,permission_record,event_date)
    VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING entry_id`,args):
    await db.query(`UPDATE pf_founder_feedback SET kind=$3,stage=$4,feedback=$5,permission_record=$6,event_date=$7,version=version+1,
    updated_at=now() WHERE entry_id=$1 AND job_id=$2 AND version=$8 RETURNING entry_id`,[...args,revision]);
  checkWrite(saved);return '/admin?section=Reviews';
}
export async function operations(db,{summaryOnly=false}={}){
  const {rows:[totals]}=await db.query(`SELECT count(*) FILTER(WHERE status IN ('ACCEPTED','PROCESSING','RETRYING')) AS active_jobs,
    count(*) FILTER(WHERE status='PROCESSING' AND qa_status='REVIEW') AS awaiting_human_review,
    count(*) FILTER(WHERE error_stage='human_review' AND status IN ('FAILED','RETRY_REQUIRED')) AS review_corrections,
    count(*) FILTER(WHERE status='COMPLETED') AS completed_jobs,count(*) FILTER(WHERE status IN ('FAILED','RETRY_REQUIRED')) AS failed_jobs,
    (SELECT coalesce(sum(available),0) FROM pf_credit_balance) available_credits,
    (SELECT count(*) FROM pf_support_request WHERE status='open') open_support FROM pf_job`);
  if(summaryOnly)return {totals};
  const {rows:jobs}=await db.query(`SELECT job_id,vehicle_name,status,attempt_count,error_stage,error_code,next_retry_at,updated_at
    FROM pf_job ORDER BY updated_at DESC,job_id LIMIT 50`);
  return {totals,jobs};
}
export async function retention(db,params){
  const range=period(params);
  const sql=receipts+`, buying AS (SELECT account_id,min(at) first_paid,max(at) last_paid,count(*) orders FROM receipts
    WHERE NOT refunded GROUP BY account_id), activity AS (SELECT account_id,max(updated_at) last_job,
    count(*) FILTER(WHERE status='COMPLETED') completed FROM pf_job GROUP BY account_id) `;
  const {rows}=await db.query(sql+`SELECT lower(u.email) email,c.display_name company,b.first_paid,b.last_paid,b.orders,
    a.last_job,coalesce(a.completed,0) completed,bal.available AS credits,
    concat_ws(' · ',CASE WHEN a.account_id IS NULL THEN 'Purchased without a listing' END,
      CASE WHEN bal.available<=1 AND NOT EXISTS(SELECT 1 FROM pf_report_subscriptions s WHERE s.account_id=b.account_id AND s.paid_through>now())
        THEN CASE WHEN bal.available=1 THEN 'One credit left' ELSE 'Credits depleted' END END,
      CASE WHEN greatest(b.last_paid,a.last_job)<now()-interval '30 days' THEN 'No purchase or job in 30 days' END,
      CASE WHEN EXISTS(SELECT 1 FROM pf_report_subscriptions s WHERE s.account_id=b.account_id AND s.status IN ('past_due','unpaid')) THEN 'Subscription payment needs attention' END) AS attention
    FROM buying b JOIN pf_customer c USING(account_id) JOIN pf_user u ON u.id=c.user_id LEFT JOIN activity a USING(account_id)
    LEFT JOIN pf_credit_balance bal USING(account_id) ORDER BY b.last_paid DESC, u.email LIMIT 100`);
  const {rows:cohorts}=await db.query(sql+`SELECT to_char(b.first_paid AT TIME ZONE 'America/Los_Angeles','YYYY-MM') first_purchase_cohort,
    count(*) payers,count(*) FILTER(WHERE b.orders>1) repeat_payers,
    count(*) FILTER(WHERE greatest(b.last_paid,a.last_job)>=now()-interval '30 days') active_30_days
    FROM buying b LEFT JOIN activity a USING(account_id) GROUP BY 1 ORDER BY 1 DESC`);
  const {rows:signup}=await db.query(sql+`SELECT to_char(coalesce(c.joined_at,c.created_at) AT TIME ZONE 'America/Los_Angeles','YYYY-MM') signup_month,
    count(*) registered_accounts,count(b.account_id) verified_payers,count(*) FILTER(WHERE b.orders>1) repeat_payers,
    count(*) FILTER(WHERE b.account_id IS NOT NULL AND greatest(b.last_paid,a.last_job)>=now()-interval '30 days') active_payers_30_days
    FROM pf_customer c LEFT JOIN buying b USING(account_id) LEFT JOIN activity a USING(account_id) GROUP BY 1 ORDER BY 1 DESC`);
  const {rows:[summary]}=await db.query(sql+`SELECT count(DISTINCT r.account_id) FILTER(WHERE b.first_paid=r.at) AS new_payers,
    count(DISTINCT r.account_id) FILTER(WHERE (b.first_paid AT TIME ZONE 'America/Los_Angeles')::date<$1) AS returning_payers,
    sum(r.sales) FILTER(WHERE r.at>b.first_paid) AS repeat_sales_cents,
    (SELECT count(*) FROM pf_report_subscriptions WHERE status='canceled') AS currently_canceled,
    (SELECT count(DISTINCT s.account_id) FROM pf_stripe_event e JOIN pf_report_subscriptions s ON s.subscription_id=e.resource_id
      WHERE e.event_type='customer.subscription.deleted' AND e.state='processed'
      AND (e.created_at AT TIME ZONE 'America/Los_Angeles')::date BETWEEN $1 AND $2) AS accounts_with_cancellation,
    (SELECT count(*) FROM buying b1 LEFT JOIN activity a1 USING(account_id)
      WHERE greatest(b1.last_paid,a1.last_job)<now()-interval '30 days') AS inactive_payers_30d
    FROM receipts r JOIN buying b USING(account_id) WHERE NOT r.refunded AND (r.at AT TIME ZONE 'America/Los_Angeles')::date BETWEEN $1 AND $2`,
    [range.from,range.to]);
  return {range,rows,cohorts,signup,summary};
}
export async function reviews(db){
  const {rows}=await db.query(`SELECT f.entry_id,f.version,f.job_id,j.vehicle_name,f.kind,f.stage,f.feedback,f.permission_record,
    f.event_date::text date,f.updated_at FROM pf_founder_feedback f JOIN pf_job j USING(job_id) ORDER BY f.updated_at DESC LIMIT 100`);
  const {rows:jobs}=await db.query(`SELECT j.job_id,j.vehicle_name,u.email FROM pf_job j JOIN pf_customer c USING(account_id) JOIN pf_user u ON u.id=c.user_id
    WHERE j.status='COMPLETED' AND EXISTS(SELECT 1 FROM pf_report_purchases p
    WHERE p.account_id=j.account_id AND NOT p.refunded) ORDER BY j.updated_at DESC LIMIT 100`);
  return {rows,jobs};
}
