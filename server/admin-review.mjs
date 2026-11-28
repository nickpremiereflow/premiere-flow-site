import {digest} from './repository.mjs';
import {transaction} from './database.mjs';
import {HttpError} from './http.mjs';
import {qualityChecks} from './quality-release.mjs';
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const owner='nick@premiereflow.com';
// Called only after createAdmin's owner-only Google session and same-origin checks.
export async function reviewDecision(db,input,acceptanceAccount){
 if(!['APPROVED','REJECTED','CORRECTION'].includes(input.decision)||!Number.isInteger(input.attempt)||!Number.isInteger(input.ordinal))throw new HttpError(400,'Invalid review.');
 if(input.decision==='APPROVED'&&qualityChecks.some(k=>input.checks?.[k]!=='PASS'))throw new HttpError(400,'Confirm every quality check before approving.');
 return transaction(db,async c=>{
  const {rows:[identity]}=await c.query('SELECT account_id FROM pf_job WHERE job_id=$1',[input.jobId]);
  if(!identity||(acceptanceAccount&&identity.account_id!==acceptanceAccount))throw new HttpError(404,'Listing not found.');
  await c.query('SELECT 1 FROM pf_customer WHERE account_id=$1 FOR UPDATE',[identity.account_id]);
  const {rows:[j]}=await c.query('SELECT * FROM pf_job WHERE job_id=$1 FOR UPDATE',[input.jobId]);
  const {rows:[r]}=await c.query('SELECT * FROM pf_image_review WHERE job_id=$1 AND attempt=$2 AND ordinal=$3 FOR UPDATE',[input.jobId,input.attempt,input.ordinal]);
  if(!r||!j.review_required||j.attempt_count!==input.attempt||r.output_sha256!==input.outputSha256||r.source_sha256!==input.sourceSha256)throw new HttpError(409,'Image version changed. Reload the review.');
  if(r.decision!=='PENDING'){
   if(r.decision===input.decision)return {status:j.status,duplicate:true};
   throw new HttpError(409,'This image already has a review decision.');
  }
  if(j.status!=='PROCESSING'||j.qa_status!=='REVIEW')throw new HttpError(409,'This attempt is no longer awaiting review.');
  const bound=await c.query("SELECT 1 FROM pf_media_object WHERE (object_id=$1 AND sha256=$2 OR object_id=$3 AND sha256=$4) AND state='verified' FOR UPDATE",[r.source_object,r.source_sha256,r.output_object,r.output_sha256]);
  if(bound.rowCount!==2)throw new HttpError(409,'Stored image version changed.');
  if(input.decision==='APPROVED'&&r.automated_qa.status!=='PASS')throw new HttpError(409,'Automated QA has not passed.');
  await c.query(`UPDATE pf_image_review SET decision=$4,reviewer=$5,reviewed_at=now(),notes=$6,checks=$7::jsonb WHERE job_id=$1 AND attempt=$2 AND ordinal=$3`,[input.jobId,input.attempt,input.ordinal,input.decision,owner,String(input.notes||'').slice(0,2000),JSON.stringify(input.checks||{})]);
  await c.query(`INSERT INTO pf_audit_event(event_key,account_id,job_id,action,details) VALUES($1,$2,$3,'image.reviewed',$4::jsonb)`,['review:'+input.jobId+':'+input.attempt+':'+input.ordinal,j.account_id,input.jobId,JSON.stringify({reviewer:owner,decision:input.decision,sourceSha256:r.source_sha256,outputSha256:r.output_sha256,ordinal:input.ordinal})]);
  let status='REVIEW_REQUIRED';
  if(input.decision!=='APPROVED'){
   status=input.decision==='CORRECTION'&&input.attempt<3?'RETRY_REQUIRED':'FAILED';
   await c.query("UPDATE pf_job SET status=$2,qa_status='FAIL',error_stage='human_review',error_code=$3,error_details=$4,next_retry_at=NULL WHERE job_id=$1",[input.jobId,status,input.decision,String(input.notes||'Human review rejected this output.').slice(0,2000)]);
   await c.query('SELECT pf_finish_credit($1,$2,$3,false)',[j.account_id,input.jobId,input.attempt]);
  }else{
   const {rows:[gate]}=await c.query('SELECT pf_review_complete($1,$2) AS ready',[input.jobId,input.attempt]);
   if(gate.ready){
    await c.query("UPDATE pf_job SET qa_status='PASS' WHERE job_id=$1",[input.jobId]);
    await c.query('SELECT pf_finish_credit($1,$2,$3,true)',[j.account_id,input.jobId,input.attempt]);status='COMPLETED';
   }
  }
  if(status!=='REVIEW_REQUIRED')await c.query(`INSERT INTO pf_command(command_id,kind,account_id,payload) VALUES($1,'job_notification',$2,$3::jsonb) ON CONFLICT DO NOTHING`,['human-result:'+input.jobId+':'+input.attempt,j.account_id,JSON.stringify({jobId:input.jobId,attempt:input.attempt,status})]);
  return {status};
 });
}
export async function reviewImage(db,store,params,acceptanceAccount){
 const side=params.get('side');if(!['source','output'].includes(side))throw new HttpError(400,'Invalid image.');
 const {rows:[r]}=await db.query(`SELECT o.object_key,o.sha256,o.byte_size,o.declared_mime FROM pf_image_review r
 JOIN pf_media_object o ON o.object_id=CASE WHEN $4='source' THEN r.source_object ELSE r.output_object END
 WHERE ($5::text IS NULL OR o.account_id=$5) AND r.job_id=$1 AND r.attempt=$2 AND r.ordinal=$3 AND o.sha256=CASE WHEN $4='source' THEN r.source_sha256 ELSE r.output_sha256 END`,[params.get('job'),Number(params.get('attempt')),Number(params.get('ordinal')),side,acceptanceAccount||null]);
 if(!r)throw new HttpError(404,'Review image not found.');
 const content=await store.read(r.object_key,{maxBytes:Number(r.byte_size)});
 if(digest(content.body)!==r.sha256)throw new HttpError(409,'Image content changed.');
 return new Response(content.body,{headers:{'content-type':r.declared_mime}});
}
export async function reviewPage(db,params=new URLSearchParams(),acceptanceAccount){
 const filter=params.get("filter")||"pending";
 if(!["pending","corrections","history"].includes(filter))throw new HttpError(400,"Invalid review filter.");
 const {rows}=await db.query(`SELECT r.*,j.vehicle_name,j.status,j.qa_status AS job_qa FROM pf_image_review r JOIN pf_job j USING(job_id)
 WHERE ($2::text IS NULL OR j.account_id=$2) AND j.review_required AND (($1='pending' AND j.attempt_count=r.attempt AND j.status='PROCESSING' AND j.qa_status='REVIEW')
 OR ($1='corrections' AND (r.decision IN ('REJECTED','CORRECTION') OR r.automated_qa->>'status'<>'PASS')) OR $1='history')
 ORDER BY j.created_at DESC,r.attempt DESC,r.ordinal LIMIT 100`,[filter,acceptanceAccount||null]);
 return `<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>PremiereFlow image review</title><style>body{font:16px system-ui;margin:24px;background:#fafafa;color:#222}article{border:1px solid #ccc;padding:20px;margin:20px 0}.images{display:flex;gap:10px}.images img{width:100%}.images figure{width:50%;margin:0}label{display:block;margin:8px}button{padding:12px;margin:6px}</style></head><body><a href="/admin">Back to admin</a><h1>Private image review</h1><nav><a href="/admin/review">Awaiting review</a> · <a href="/admin/review?filter=corrections">Corrections and rejections</a> · <a href="/admin/review?filter=history">Review history</a></nav><p>Every submitted image requires approval (3–10 images per paid listing). Reject or Request Correction holds delivery and releases the reserved credit. Corrections use the existing bounded retry flow.</p>${rows.length?'':'<p>No images awaiting review.</p>'}${rows.map(r=>{
 const q=new URLSearchParams({job:r.job_id,attempt:r.attempt,ordinal:r.ordinal});return `<article><h2>${esc(r.vehicle_name)} · Image ${r.ordinal+1} · Attempt ${r.attempt} · ${esc(r.decision)}</h2><div class="images"><figure><img src="/admin/review-image?${q}&side=source"><figcaption>Original</figcaption></figure><figure><img src="/admin/review-image?${q}&side=output"><figcaption>Processed</figcaption></figure></div><p>Automated QA: ${esc(r.automated_qa.status)} (${esc(r.automated_qa.scope)}) — ${esc(r.automated_qa.notes)}</p><p>Listing: ${esc(r.status)} · Reviewed: ${esc(r.reviewed_at||'Not reviewed')} · ${esc(r.notes)}</p>${r.decision==='PENDING'&&r.status==='PROCESSING'&&r.job_qa==='REVIEW'?`<form method="post" action="/admin/review">${Object.entries({jobId:r.job_id,attempt:r.attempt,ordinal:r.ordinal,sourceSha256:r.source_sha256,outputSha256:r.output_sha256}).map(([k,v])=>`<input type="hidden" name="${k}" value="${esc(v)}">`).join('')}${qualityChecks.map(k=>`<label><input type="checkbox" name="${k}" value="PASS"> ${esc(k)} verified against original</label>`).join('')}<label>Review notes <textarea name="notes" maxlength="2000"></textarea></label><button name="decision" value="APPROVED">Approve</button><button name="decision" value="REJECTED">Reject</button><button name="decision" value="CORRECTION">Request Correction</button></form>`:''}</article>`;}).join('')}</body></html>`;
}
