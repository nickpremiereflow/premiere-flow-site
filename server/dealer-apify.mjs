import {transaction} from './database.mjs';
import {fingerprint,registerSource,importBusiness,evidence,enqueue,protectedBusiness,qualifyBusiness} from './dealer-research.mjs';

export const APIFY_USER='v8Yfsyl3chhkWEvqd';
export const DISCOVERY_ACTOR='oqcYqMcZgEHEygm0u';
export const VERIFIER_ACTOR='Gr2MhVwGbJKZFO7vC';
const TERMINAL=new Set(['SUCCEEDED','FAILED','TIMED-OUT','ABORTED']);
const PERIOD_END=Date.parse('2026-12-01T00:00:00Z');
const PROVIDER='apify-bounded-v1';
// Human-observed billing receipt, not a claim that a scoped token can read billing.
// This authorizes one run only; another review is required for any later launch.
export const CREDIT_REVIEW={userId:APIFY_USER,referenceRun:'qIf89ftmEIRfsljBU',
  observedAt:'2026-11-17T21:16:00Z',expiresAt:'2026-11-18T01:16:00Z',
  ceilingUsd:5,usedUsd:1.40,remainingUsd:3.60,maxRuns:1,
  source:'https://console.apify.com/billing/current-period',hardStopVerified:true};
export function reviewedCreditGate(run,now=Date.now(),review=CREDIT_REVIEW) {
  if(run.userId!==APIFY_USER || run.actId!==DISCOVERY_ACTOR || run.id!==review.referenceRun)
    throw new Error('Apify run ownership mismatch');
  if(!review.hardStopVerified || review.ceilingUsd!==5 || review.usedUsd+review.remainingUsd!==5 || review.maxRuns!==1 || review.remainingUsd<1)
    throw new Error('Free-limit review is invalid');
  if(now<Date.parse(review.observedAt)||now>=Date.parse(review.expiresAt)||now>=PERIOD_END)
    throw new Error('Fresh account balance review required; no automatic spending');
  return {ceilingUsd:review.ceilingUsd,usedUsd:review.usedUsd,remainingUsd:review.remainingUsd,reviewedAt:review.observedAt,expiresAt:review.expiresAt};
}
export function apifyClient(token,transport=fetch) {
  if (!token || !token.startsWith('apify_api_')) throw new Error('Apify credential is not configured');
  return async (path,{method='GET',body}={})=>{
    if (!/^\/(users\/me(?:\/limits|\/usage\/monthly)?|acts\/[A-Za-z0-9]+(?:\/runs)?|actor-runs\/[A-Za-z0-9]+(?:\/abort)?|datasets\/[A-Za-z0-9]+\/items)(?:\?|$)/.test(path))
      throw new Error('Unapproved Apify API route');
    if(method!=='GET' && !(method==='POST' && new RegExp('^/(acts/('+DISCOVERY_ACTOR+'|'+VERIFIER_ACTOR+')/runs|actor-runs/[A-Za-z0-9]+/abort)(\\?|$)').test(path))) throw new Error('Unapproved Apify write');
    const response=await transport('https://api.apify.com/v2'+path,{method,redirect:'error',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(12000)});
    if (!response.ok) throw new Error('Apify request failed for '+path.split('?')[0]+' (HTTP '+response.status+')');
    const result=await response.json();return result.data ?? result;
  };
}
export function freeCreditGate(user,limits,now=Date.now()) {
  if (user.id!==APIFY_USER) throw new Error('Apify account mismatch');
  const cap=limits.limits?.maxMonthlyUsageUsd,used=limits.current?.monthlyUsageUsd;
  if (typeof cap!=='number' || cap<=0 || cap>5 || typeof used!=='number' || used<0)
    throw new Error('Verified free-credit ceiling unavailable');
  if (!Number.isFinite(Date.parse(limits.monthlyUsageCycle?.startAt)) || !Number.isFinite(Date.parse(limits.monthlyUsageCycle?.endAt)) || now<Date.parse(limits.monthlyUsageCycle.startAt) || now>Date.parse(limits.monthlyUsageCycle.endAt) || now>=PERIOD_END || Date.parse(limits.monthlyUsageCycle.endAt)>=PERIOD_END+86400000)
    throw new Error('Existing-credit authorization expired; review next billing period');
  if (cap-used<1 || Number(limits.current?.activeActorJobCount)!==0)
    throw new Error('Insufficient free-credit safety margin or another Actor is running');
  return {ceilingUsd:cap,usedUsd:used,remainingUsd:cap-used};
}
export function discoveryInput(city) {
  if (!['New Britain','Wethersfield','Newington'].includes(city)) throw new Error('Unreviewed discovery territory');
  return {businessType:'Custom',location:city+', CT',searchQuery:'independent used car dealerships in '+city+', CT',
    maxResults:6,enrichEmails:false,verifyEmails:false,enrichSocials:false};
}
export function discoveryRecord(row,run) {
  const match=String(row.address||'').match(/^(.*),\s*([^,]+),\s*([A-Z]{2})\s+(\d{5})/);
  if (!row.name || !match) throw new Error('Discovery schema requires review');
  return {name:row.name,website:row.website,phone:row.phone,address:match[1],city:match[2],region:match[3],country:'US',
    sourceRecord:fingerprint([row.name.toLowerCase(),row.address.toLowerCase()]),
    url:row.mapsUrl||'https://console.apify.com/view/runs/'+run.id,observedAt:run.finishedAt,
    confidence:'provider_reported',contacts:[],raw:row,runId:run.id};
}
async function saveRun(db,operation,run,api) {
  if (run.userId!==APIFY_USER || run.actId!==DISCOVERY_ACTOR) throw new Error('Apify run ownership mismatch');
  if (!TERMINAL.has(run.status)) return {status:run.status,runId:run.id};
  if (!Number.isFinite(run.usageTotalUsd) || run.usageTotalUsd<0) throw new Error('Exact run cost unavailable');
  const receipt={...(operation.result||{}),runStatus:run.status,observedCostUsd:run.usageTotalUsd,
    finishedAt:run.finishedAt,lastObservedAt:new Date().toISOString(),datasetId:run.defaultDatasetId};
  // Costs can settle after the run finishes. Keep a full reservation until a later poll.
  if (!receipt.imported && run.status==='SUCCEEDED') {
    if (!/^[A-Za-z0-9]+$/.test(run.defaultDatasetId||'')) throw new Error('Run dataset missing');
    const rows=await api('/datasets/'+run.defaultDatasetId+'/items?format=json&limit=100&offset=0');
    if (!Array.isArray(rows) || rows.length>=100) throw new Error('Discovery result requires bounded schema review');
    await registerSource(db,{id:'apify-dealer-discovery',kind:'reviewed_export',
      policyURL:'https://apify.com/samstorm/auto-dealer-lead-scraper',
      permissionBasis:'User-authorized public business facts; no image retrieval or outbound contact.',
      reviewedAt:new Date().toISOString(),allowedOrigins:[],enabled:true});
    let created=0,held=0;
    for (const row of rows) {
      const record=discoveryRecord(row,run),saved=await importBusiness(db,'apify-dealer-discovery',record);
      if(saved.created) created++;
      const outside=record.region!=='CT'||record.city.toLowerCase()!==receipt.city.toLowerCase();
      const irrelevant=!/used car dealer|car dealer|auto dealer/i.test(row.category||'')||/credit union|rental|repair|parts|salvage/i.test(row.category||'');
      if (outside||irrelevant) {
        held++;
        await evidence(db,saved.id,'apify-dealer-discovery',{kind:'qualification',sourceRecord:run.id+':targeting',
          url:record.url,observedAt:run.finishedAt,confidence:'provider_reported',
          evidence:{disqualifiedReason:outside?'Outside the requested city':'Not a qualifying dealership'}});
      }
      await qualifyBusiness(db,saved.id);
      // Identity and suppression checks precede all website/contact work.
      if (!outside&&!irrelevant&&!await protectedBusiness(db,saved.id))
        await enqueue(db,{lane:'qualification',businessId:saved.id,key:'apify-review:'+saved.observation,
          payload:{sourceId:'apify-dealer-discovery'}});
    }
    Object.assign(receipt,{imported:true,rows:rows.length,created,held});
  }
  const stable=Date.now()-Date.parse(run.finishedAt)>=300000 &&
    operation.result?.observedCostUsd===run.usageTotalUsd &&
    Date.now()-Date.parse(operation.result?.lastObservedAt)>=60000;
  const cost=Math.ceil(run.usageTotalUsd*1e6);
  if(cost>Number(operation.reserved_micros)) throw new Error('Run cost exceeded reserved free-credit ceiling');
  await db.query(`UPDATE pf_research_operation SET result=$2,status=$3,actual_micros=$4 WHERE fingerprint=$1`,
    [operation.fingerprint,JSON.stringify(receipt),stable?'completed':'dispatched',stable?cost:null]);
  return {status:stable?'completed':'settling',runId:run.id,costUsd:run.usageTotalUsd,...receipt};
}
export async function researchTick(db,env,{api=apifyClient(env.PF_APIFY_TOKEN),launch=false}={}) {
  const pending=(await db.query(`SELECT * FROM pf_research_operation WHERE provider=$1 AND status IN ('dispatched','uncertain') ORDER BY reserved_at LIMIT 1`,[PROVIDER])).rows[0];
  if(pending) {
    if(!pending.provider_id) return {status:'blocked',reason:'Ambiguous dispatch requires reconciliation; no automatic replay'};
    return saveRun(db,pending,await api('/actor-runs/'+pending.provider_id),api);
  }
  if(!launch) return {status:'idle'};
  const reference=await api('/actor-runs/'+CREDIT_REVIEW.referenceRun);
  const credit=reviewedCreditGate(reference);
  const selection=await transaction(db,async client=>{
    await client.query('SELECT pg_advisory_xact_lock(7101605)');
    const all=(await client.query('SELECT * FROM pf_research_operation WHERE provider=$1 ORDER BY reserved_at',[PROVIDER])).rows;
    if(all.some(r=>r.status!=='completed')) return null;
    // One six-result search from the freshly reviewed November allowance.
    // The entire remaining account ceiling is reserved, including proxy/compute costs.
    // maxTotalChargeUsd only caps Actor events; it is never treated as a total-cost cap.
    if(all.length>=CREDIT_REVIEW.maxRuns || all.some(r=>Date.now()-Date.parse(r.reserved_at)<86400000)) return null;
    if(all.reduce((sum,r)=>sum+Number(r.actual_micros||0),0)>=1500000) return null;
    const city=['New Britain','Wethersfield'][all.length],key='apify-bounded-v1:'+city+':2026-11';
    const row=(await client.query(`INSERT INTO pf_research_operation(fingerprint,provider,status,reserved_micros,result)
      VALUES($1,$2,'dispatched',$3,$4) ON CONFLICT DO NOTHING RETURNING *`,
      [key,PROVIDER,Math.ceil(credit.remainingUsd*1e6),JSON.stringify({city,creditAtStart:credit})])).rows[0];
    return row;
  });
  if(!selection) return {status:'held',reason:'Daily run, lifetime run or spend threshold reached'};
  try {
    const run=await api('/acts/'+DISCOVERY_ACTOR+'/runs?timeout=90&memory=256&maxItems=6&maxTotalChargeUsd=0.35&waitForFinish=0',
      {method:'POST',body:discoveryInput(selection.result.city)});
    if (!/^[A-Za-z0-9]+$/.test(run.id||'') || run.userId!==APIFY_USER || run.actId!==DISCOVERY_ACTOR)
      throw new Error('Unexpected run identity');
    await db.query('UPDATE pf_research_operation SET provider_id=$2 WHERE fingerprint=$1',[selection.fingerprint,run.id]);
    return {status:'started',runId:run.id,city:selection.result.city,credit};
  } catch(error) {
    await db.query("UPDATE pf_research_operation SET status='uncertain' WHERE fingerprint=$1",[selection.fingerprint]);
    throw error;
  }
}
