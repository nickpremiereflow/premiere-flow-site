// Isolated real PostgreSQL semantics, no Production credentials or network.
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
import {readFile,readdir} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {randomUUID,randomBytes} from 'node:crypto';
import {createAdmin} from '../server/admin.mjs';
import {hash,cookieNames} from '../server/admin-login.mjs';
import {digest} from '../server/repository.mjs';
import {reviewPage,reviewDecision} from '../server/admin-review.mjs';
import {enginePipeline} from '../server/engine-pipeline.mjs';
import {mediaService} from '../server/media-service.mjs';
import {engineDispatch} from '../server/engine-dispatch.mjs';
import {qualityChecks} from '../server/quality-release.mjs';
const N=Number(process.env.LISTING_TEST_COUNT||10);
assert.ok(N>=3&&N<=10);
const pg=new PGlite();
const query=async(...args)=>{const r=await pg.query(...args);return {...r,rowCount:r.rows.length||r.affectedRows||0};};
const db={query,connect:async()=>({query,release(){}})};
for(const f of (await readdir(new URL('../migrations/',import.meta.url))).filter(f=>f.endsWith('.sql')).sort())await pg.exec(await readFile(new URL('../migrations/'+f,import.meta.url),'utf8'));
await pg.exec("INSERT INTO pf_user(id,name,email) VALUES('u','Fixture','fixture@example.com'); INSERT INTO pf_customer(account_id,user_id,baseline_tier) VALUES('c','u','Partner Pack');");
async function fixture({qaStatus="PASS"}={}){
 const job=randomUUID(),source=randomUUID(),output=randomUUID(),token=randomBytes(32).toString('base64url'),hash=digest(token),url='https://example.com/api/media/groups/'+output+'~'+N+'/';
 await query(`INSERT INTO pf_job(job_id,account_id,fingerprint,payload,status,attempt_count,expected_images,source_url) VALUES($1,'c','f','{}','PROCESSING',1,$3,$2)`,[job,'https://example.com/api/media/groups/'+source+'~'+N+'/',N]);
 await query("INSERT INTO pf_job_attempt(job_id,attempt,state) VALUES($1,1,'PROCESSING')",[job]);
 await query("INSERT INTO pf_credit_reservation(job_id,account_id,attempt,units,state) VALUES($1,'c',1,1,'reserved')",[job]);
 await query("INSERT INTO pf_engine_dispatch(job_id,attempt,account_id,payload,state,claimed_ticket_hash,claimed_at) VALUES($1,1,'c','{}','claimed',$2,now())",[job,hash]);
 for(const [id,kind] of [[source,'source'],[output,'generated']])await query(`INSERT INTO pf_media_group(group_id,account_id,namespace,kind,expected_files,canonical_url,fingerprint,state,job_id,attempt,sealed_at) VALUES($1,'c','preview',$2,$6,$3,$4,'sealed',$5,1,now())`,[id,kind,'https://example.com/api/media/groups/'+id+'~'+N+'/',hash,job,N]);
 const assets=[];
 for(let i=0;i<N;i++)for(const [group,role] of [[source,'source'],[output,'generated']]){
  const id=randomUUID(),sha=String(i+1).padStart(64,role==='source'?'b':'c');
  await query(`INSERT INTO pf_media_object(object_id,group_id,account_id,role,ordinal,object_key,declared_mime,allocated_bytes,state,byte_size,sha256,etag,upload_expires_at,verified_at) VALUES($1,$2,'c',$3,$4,$5,'image/jpeg',100,'verified',100,$6,'etag',now(),now())`,[id,group,role,i,'v1/preview/'+id,sha]);
  if(role==='generated')assets.push({ordinal:i,url:url+'nth/'+i+'/',mimeType:'image/jpeg',byteSize:100,sha256:sha});
 }
 const qaMedia=mediaService(db,{prefix:'v1/preview/'},'https://example.com');
 const outputs=(await query("SELECT object_id FROM pf_media_object WHERE group_id=$1 ORDER BY ordinal",[output])).rows;
 for(const [ordinal,o] of outputs.entries()){
  const receipt={ticket:token,jobId:job,attempt:1,action:'qa',objectId:o.object_id,qaText:ordinal===0?qaStatus:'PASS'};
  await qaMedia.engineMedia(receipt);await qaMedia.engineMedia(receipt);
 }
 assert.equal((await query('SELECT count(*)::int n FROM pf_image_review WHERE job_id=$1',[job])).rows[0].n,N);
 await assert.rejects(()=>qaMedia.engineMedia({ticket:token,jobId:job,attempt:1,action:'qa',objectId:outputs[1].object_id,qaText:'FAIL changed wheels'}));

 const result={jobId:job,attempt:1,status:'COMPLETED',outputUrl:url,qaStatus:'PASS',qaNotes:'fixture batch QA'};
 if(qaStatus!=='PASS'){Object.assign(result,{status:'FAILED',outputUrl:'',qaStatus:'FAIL',errorStage:'automated_qa',errorCode:'QUALITY_FAILED'});assets.length=0;}
 const apply=()=>query('SELECT pf_apply_engine_result($1,$2,$3,$4) AS result',[hash,result,'d'.repeat(64),JSON.stringify(assets)]);
 await apply();
 assert.equal((await query('SELECT status FROM pf_job WHERE job_id=$1',[job])).rows[0].status,qaStatus==='PASS'?'PROCESSING':'FAILED');
 assert.equal((await query('SELECT count(*)::int n FROM pf_command WHERE payload->>\'jobId\'=$1',[job])).rows[0].n,qaStatus==='PASS'?0:1);
 assert.equal((await apply()).rows[0].result.duplicate,true);
 return job;
}
const inputs=async job=>(await query('SELECT * FROM pf_image_review WHERE job_id=$1 ORDER BY ordinal',[job])).rows.map(r=>({jobId:job,attempt:1,ordinal:r.ordinal,sourceSha256:r.source_sha256,outputSha256:r.output_sha256,decision:'APPROVED',checks:Object.fromEntries(qualityChecks.map(k=>[k,'PASS']))}));
const job=await fixture(),images=await inputs(job);
const messages=[],signatures=[];
const media=mediaService(db,{prefix:'v1/preview/',download:async key=>{signatures.push(key);return {url:'https://fixture.invalid/private-object'};}},'https://example.com');
const pipeline=enginePipeline({database:db,accounts:{},bridge:async(kind,payload)=>{messages.push({kind,payload});return {delivery:'sent',messageId:'fixture-message'};},uploads:{},baseURL:'https://example.com',media});
const outputURL=(await query('SELECT output_url FROM pf_job WHERE job_id=$1',[job])).rows[0].output_url;
const account={accountId:'c',userId:'u'};
await assert.rejects(()=>media.downloadManifest(account,outputURL));
await assert.rejects(()=>media.assetAccess(account,outputURL+'nth/0/'));
await pipeline.maintenance();assert.equal(messages.length,0);assert.equal(signatures.length,0);

await assert.rejects(()=>reviewDecision(db,{...images[0],outputSha256:'0'.repeat(64)}),/version changed/);
await assert.rejects(()=>reviewDecision(db,{...images[0],checks:{}}),/every quality check/);
await assert.rejects(()=>query('SELECT pf_finish_credit(\'c\',$1,1,true)',[job]),/DELIVERY_NOT_VERIFIED|HUMAN_REVIEW_REQUIRED/);
for(const i of images.slice(0,N-1))assert.equal((await reviewDecision(db,i)).status,'REVIEW_REQUIRED');
await pipeline.maintenance();assert.equal(messages.length,0);
await assert.rejects(()=>media.downloadManifest(account,outputURL));
assert.equal((await reviewDecision(db,images[N-1])).status,'COMPLETED');
const packageManifest=await media.downloadManifest(account,outputURL);
assert.equal(packageManifest.files.length,N);assert.equal(new Set(signatures).size,N);
await pipeline.maintenance();await pipeline.maintenance();assert.equal(messages.length,1);
assert.match(messages[0].payload.subject,/ready/);
await assert.rejects(()=>media.downloadManifest({accountId:'foreign',userId:'other'},outputURL));
assert.equal((await reviewDecision(db,images[N-1])).duplicate,true);
assert.equal((await query("SELECT count(*)::int n FROM pf_credit_ledger WHERE job_id=$1 AND kind='consume'",[job])).rows[0].n,1);
assert.equal((await query("SELECT count(*)::int n FROM pf_command WHERE payload->>'jobId'=$1",[job])).rows[0].n,1);
// Changing the persisted image version invalidates the release check immediately.
const reviewed=(await query('SELECT output_object,output_sha256 FROM pf_image_review WHERE job_id=$1 AND ordinal=0',[job])).rows[0];
await query('UPDATE pf_media_object SET sha256=$2 WHERE object_id=$1',[reviewed.output_object,'f'.repeat(64)]);
assert.equal((await query('SELECT pf_review_complete($1,1) AS ready',[job])).rows[0].ready,false);
await assert.rejects(()=>media.downloadManifest(account,outputURL));
await query('UPDATE pf_media_object SET sha256=$2 WHERE object_id=$1',[reviewed.output_object,reviewed.output_sha256]);
// Unique ticket per fixture, as in real dispatch.
await query('UPDATE pf_engine_dispatch SET claimed_ticket_hash=$1 WHERE job_id=$2',['e'.repeat(64),job]);
const rejected=await fixture(),rejectImages=await inputs(rejected);
assert.equal((await reviewDecision(db,{...rejectImages[0],decision:'CORRECTION'})).status,'RETRY_REQUIRED');
await reviewDecision(db,{...rejectImages[0],decision:'CORRECTION'});
assert.equal((await query("SELECT count(*)::int n FROM pf_credit_ledger WHERE job_id=$1 AND kind='release'",[rejected])).rows[0].n,1);
await assert.rejects(()=>reviewDecision(db,rejectImages[1]),/no longer awaiting/);
assert.match(await reviewPage(db,new URLSearchParams('filter=corrections')),/CORRECTION/);
await pg.exec("INSERT INTO pf_membership(account_id,user_id,role) VALUES('c','u','owner'); INSERT INTO pf_credit_ledger(entry_key,account_id,kind,amount,reason) VALUES('fixture:grant','c','grant',10,'Fixture paid pack');");
const dispatcher=engineDispatch(db,{mediaBaseURL:'https://example.com'});
const customer={accountId:'c',userId:'u',email:'fixture@example.com'};
const retry={action:'retry',jobId:rejected,expectedAttempt:1};
const retried=await dispatcher.enqueue(customer,retry);assert.equal(retried.attempt,2);
assert.equal((await dispatcher.enqueue(customer,retry)).created,false);
await assert.rejects(()=>reviewDecision(db,rejectImages[1]),/version changed/);
assert.equal((await query("SELECT count(*)::int n FROM pf_credit_ledger WHERE job_id=$1 AND attempt=2 AND kind='reserve'",[rejected])).rows[0].n,1);
const autoFailed=await fixture({qaStatus:'FAIL changed wheels'});
const failedImages=await inputs(autoFailed);
assert.match(await reviewPage(db,new URLSearchParams('filter=corrections')),/FAIL changed wheels/);
await assert.rejects(()=>reviewDecision(db,failedImages[0]),/no longer awaiting/);
const adminToken=randomBytes(32).toString('base64url');
await query('INSERT INTO pf_admin_identity VALUES($1,$2)',['nick@premiereflow.com','fixture-google-sub']);
await query("INSERT INTO pf_admin_session VALUES($1,$2,now()+interval '1 hour')",[hash(adminToken),'nick@premiereflow.com']);
const actualAdmin=createAdmin({db,env:{},origin:'https://example.com'});
const request=()=>new Request('https://example.com/admin/review?filter=corrections',{headers:{cookie:cookieNames.session+'='+adminToken}});
assert.equal((await actualAdmin(request())).status,200);
await query("UPDATE pf_admin_session SET expires_at=now()-interval '1 second'");
assert.equal((await actualAdmin(request())).status,401);
console.log('PASS: real database-backed owner session grants review access, expired session denied; no Google network calls used.');
console.log('PASS: per-image QA persisted through the real media endpoint, duplicate receipts idempotent, conflicting QA rejected, automated failures visible but not approvable.');
console.log('PASS: private download gate, cross-account denial, N distinct download entries, completion-email outbox once, stale-byte download denial, correction queue visibility, bounded same-job retry and old-approval invalidation.');
console.log('PASS: real SQL callback hold, duplicate callback, stale version, incomplete checks, N-of-N approval, single consume/notification, correction releases once, no approval after rejection.');

// Real SQL intake: variable source counts, duplicate-byte rejection, one credit per listing.
async function intake(count,{duplicate=false}={}) {
 const id=randomUUID(),g=randomUUID(),url='https://example.com/api/media/groups/'+g+'~'+count+'/';
 await query(`INSERT INTO pf_media_group(group_id,account_id,namespace,kind,expected_files,canonical_url,fingerprint,state,sealed_at) VALUES($1,'c','preview','source',$2,$3,$4,'sealed',now())`,[g,count,url,digest(g)]);
 for(let i=0;i<count;i++)for(const role of ['source','source_preview']) {
  const oid=randomUUID();
  await query(`INSERT INTO pf_media_object(object_id,group_id,account_id,role,ordinal,object_key,declared_mime,allocated_bytes,state,byte_size,sha256,etag,upload_expires_at,verified_at) VALUES($1,$2,'c',$3,$4,$5,'image/jpeg',100,'verified',100,$6,'etag',now(),now())`,[oid,g,role,i,'v1/preview/'+oid,digest(duplicate?'same':g+role+i)]);
 }
 const payload={action:'submit',jobId:id,accountId:'c',email:'fixture@example.com',vehicleName:'Fixture car',showroomColor:'White (default)',logoPlacement:'No Logo',uploadcareUrl:url,thumbnail:url+'nth/0/'};
 const submit=()=>query('SELECT pf_enqueue_engine($1,$2,$3,$4,$5) AS result',['c','u',id,digest(id),payload]);
 if(duplicate||count<3){
  await assert.rejects(submit,new RegExp(duplicate?'DISTINCT_PHOTOS_REQUIRED':'LISTING_PHOTO_COUNT_INVALID'));
  assert.equal((await query('SELECT count(*)::int n FROM pf_credit_reservation WHERE job_id=$1',[id])).rows[0].n,0);
 }else{
  assert.equal((await submit()).rows[0].result.created,true);
  assert.equal((await submit()).rows[0].result.created,false);
  assert.equal((await query('SELECT expected_images FROM pf_job WHERE job_id=$1',[id])).rows[0].expected_images,count);
  assert.equal((await query('SELECT sum(units)::int n FROM pf_credit_reservation WHERE job_id=$1',[id])).rows[0].n,1);
 }
}
for(const count of [1,2,3,5,7,8,10])await intake(count);
await intake(3,{duplicate:true});
console.log('PASS: SQL intake accepts 3/5/7/8/10, rejects 1/2 and duplicate bytes before reserving credits; replay reserves exactly one listing credit.');

console.log('Listing size validated:',N);
await pg.close();
