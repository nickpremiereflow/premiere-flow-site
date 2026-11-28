import {setTimeout as delay} from 'node:timers/promises';
import {readPublicResource,publicURL} from './public-resource.mjs';
import {robotsAllows} from './listing-import.mjs';
import {transaction} from './database.mjs';
import {claim,finish,assertLease,protectedBusiness,domainSlot,evidence,saveContact,qualifyBusiness,
  importBusiness,enqueue,fingerprint,researchConfig} from './dealer-research.mjs';
import {ctDealer,ctPageURL,apifyPageURL,mappedDealer,pageContacts,inventoryEvidence} from './dealer-sources.mjs';

export function createResearchReader(db,config=researchConfig(),read=readPublicResource) {
  return async function readPage(sourceId,value,{deadline=Date.now()+24000,job}={}) {
    const source=(await db.query('SELECT * FROM pf_research_source WHERE id=$1 AND enabled',[sourceId])).rows[0];
    if (!source) throw new Error('Source permission review required');
    const url=publicURL(value).href;
    if (!source.allowed_origins.includes(new URL(url).origin)) throw new Error('Source origin is not authorized');
    if (job) await assertLease(db,job);
    const policyRequest=new URL(url).pathname==='/robots.txt';
    const permitted=async destination=>{
      if (!source.allowed_origins.includes(destination.origin)) throw new Error('Redirect permission review required');
      if (policyRequest && destination.pathname!=='/robots.txt') throw new Error('Robots policy redirect requires review');
      if (source.kind==='official_business' && destination.pathname!=='/robots.txt') {
        const policy=await readPage(sourceId,destination.origin+'/robots.txt',{deadline,job});
        if (!robotsAllows(policy.body,destination)) throw new Error('Source robots policy restricts access');
      }
    };
    await permitted(new URL(url));
    const cached=(await db.query('SELECT * FROM pf_research_cache WHERE url=$1 AND source_id=$2 AND expires_at>now()',[url,sourceId])).rows[0];
    if (cached) return {body:cached.body,url,fetchedAt:cached.fetched_at,cached:true};
    const remaining=()=>Math.min(12000,deadline-Date.now());
    if (remaining()<1) throw new Error('Research time budget exhausted');
    const response=await read(url,{timeoutMs:remaining(),maxBytes:1000000,beforeRequest:async destination=>{
      await permitted(destination);
      if (job) {
        await assertLease(db,job);
        if (job.business_id && await protectedBusiness(db,job.business_id)) throw new Error('Business is protected');
      }
      const wait=await domainSlot(db,destination.hostname,config.domainIntervalMs);
      if (wait>=remaining()) throw new Error('Research time budget exhausted');
      if (wait) await delay(wait);
    }});
    const noPolicy=policyRequest && [404,410].includes(response.status);
    if (response.status!==200 && !noPolicy) throw new Error('Source returned HTTP '+response.status);
    const contentType=noPolicy ? 'text/plain' : String(response.headers['content-type'] || '');
    if (!/html|json|text\/plain/i.test(contentType)) throw new Error('Unsupported research content');
    const body=noPolicy ? '' : response.body.toString('utf8'),at=new Date();
    await db.query(`INSERT INTO pf_research_cache(url,source_id,body,content_type,fetched_at,expires_at)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(url) DO UPDATE SET source_id=excluded.source_id,
      body=excluded.body,content_type=excluded.content_type,fetched_at=excluded.fetched_at,expires_at=excluded.expires_at`,
      [url,sourceId,body,contentType,at,new Date(at.getTime()+config.cacheMs)]);
    return {body,url:response.url,fetchedAt:at,cached:false};
  };
}
export async function coverageWorker(db,job,{readPage,config}) {
  const p=job.payload,limit=p.pageSize || 100;
  let offset=p.offset || 0,seen=p.recordsSeen || 0,created=p.created || 0,skipped=p.skipped || 0;
  const deadline=Date.now()+config.contactBudgetMs;
  for (let page=0;page<config.maxPages;page++) {
    const url=p.adapter==='ct' ? ctPageURL({city:p.city,offset,limit}) : p.adapter==='apify_dataset' ? apifyPageURL(p.datasetId,offset,limit) : null;
    if (!url) throw new Error('Unsupported coverage adapter');
    const response=await readPage(p.sourceId,url,{deadline,job});
    const rows=JSON.parse(response.body);
    if (!Array.isArray(rows)) throw new Error('Dataset page is not a record array');
    for (const row of rows) {
      await assertLease(db,job);
      const record=p.adapter==='ct' ? ctDealer(row,new Date(response.fetchedAt).toISOString()) : mappedDealer(row,p.mapping,
        {observedAt:p.datasetObservedAt,sourceURL:p.datasetSourceURL});
      if (!record) {skipped++;continue;}
      const business=await importBusiness(db,p.sourceId,record);
      if (business.created) created++;
      await enqueue(db,{lane:'qualification',businessId:business.id,key:'qualify:'+business.observation,
        payload:{sourceId:p.sourceId}});
    }
    seen+=rows.length;offset+=rows.length;
    // Persist the raw offset only after every record was saved. Repeated pages are idempotent.
    await db.query(`UPDATE pf_research_job SET payload=payload || $3::jsonb WHERE id=$1 AND lease_token=$2 AND lease_until>now()`,
      [job.id,job.lease_token,JSON.stringify({offset,recordsSeen:seen,created,skipped})]);
    if (rows.length<limit) return {complete:true,recordsSeen:seen,created,skipped,offset};
  }
  // A bounded batch is explicitly incomplete. The continuation is a durable job.
  await enqueue(db,{lane:'coverage',key:job.dedupe_key.split(':offset:')[0]+':offset:'+offset,
    payload:{...p,offset,recordsSeen:seen,created,skipped}});
  return {complete:false,recordsSeen:seen,created,skipped,offset,continuationQueued:true};
}
async function businessPage(db,job) {
  const business=(await db.query('SELECT * FROM pf_research_business WHERE id=$1',[job.business_id])).rows[0];
  const source=(await db.query("SELECT * FROM pf_research_source WHERE id=$1 AND kind='official_business' AND enabled",[job.payload.sourceId])).rows[0];
  if (!business?.domain || !source || !job.payload.url || new URL(job.payload.url).hostname.replace(/^www\./,'')!==business.domain)
    throw new Error('Reviewed official business page required');
  return {business,source};
}
export async function contactWorker(db,job,{readPage,config}) {
  const {business}=await businessPage(db,job);
  const budget=(job.payload.deep ? config.deepBudgetMs : config.contactBudgetMs)-Number(job.elapsed_ms);
  if (budget<=0) throw new Error('Research time budget exhausted');
  const deadline=Date.now()+budget;
  const queue=[job.payload.url],visited=new Set();let found=0;
  while (queue.length && visited.size<config.maxPages && Date.now()<deadline) {
    const url=queue.shift();if(visited.has(url))continue;visited.add(url);
    const page=await readPage(job.payload.sourceId,url,{deadline,job});
    const extracted=pageContacts(page.body,page.url);
    await transaction(db,async client=>{
      await assertLease(client,job);
      if (await protectedBusiness(client,business.id)) throw new Error('Business is protected');
      const proof=await evidence(client,business.id,job.payload.sourceId,{url:page.url,sourceRecord:page.url,
        observedAt:new Date(page.fetchedAt).toISOString(),kind:'contact_publication',confidence:'official_business_page',
        evidence:{contacts:extracted.contacts,contentHash:fingerprint(page.body)}});
      for (const contact of extracted.contacts) await saveContact(client,business.id,contact,proof);
    });
    found+=extracted.contacts.length;queue.push(...extracted.pages.filter(x=>!visited.has(x)));
  }
  const result=await transaction(db,async client=>{await assertLease(client,job);return qualifyBusiness(client,business.id,config);});
  if (!found && config.deepRetry && result.fit==='high' && !job.payload.deep)
    await enqueue(db,{lane:'contact',businessId:business.id,key:'contact-deep:'+business.id,
      payload:{...job.payload,deep:true},maxAttempts:1});
  return {...result,pagesVisited:visited.size,contactsObserved:found,remainingPages:queue.length,
    timeBudgetExhausted:Date.now()>=deadline};
}
export async function qualificationWorker(db,job,{readPage,config}) {
  if (job.payload.url) {
    await businessPage(db,job);
    const page=await readPage(job.payload.sourceId,job.payload.url,{job});
    await assertLease(db,job);
    await evidence(db,job.business_id,job.payload.sourceId,{sourceRecord:page.url,url:page.url,
      observedAt:new Date(page.fetchedAt).toISOString(),kind:'qualification',confidence:'published_structured_inventory',
      evidence:inventoryEvidence(page.body,page.url,new Date(page.fetchedAt).toISOString())});
  }
  return transaction(db,async client=>{await assertLease(client,job);return qualifyBusiness(client,job.business_id,config);});
}
export async function workOne(db,lane,{config=researchConfig(),readPage=createResearchReader(db,config)}={}) {
  const job=await claim(db,lane,config);
  if (!job) return null;
  try {
    await assertLease(db,job);
    const held=job.business_id && await protectedBusiness(db,job.business_id);
    if (held) {await finish(db,job,{blocked:true,result:{reason:held}});return {id:job.id,status:'blocked',reason:held};}
    const workers={coverage:coverageWorker,contact:contactWorker,qualification:qualificationWorker};
    const result=await workers[lane](db,job,{config,readPage});
    await finish(db,job,{result});
    return {id:job.id,status:'completed',result};
  } catch (error) {
    const blocked=/permission|authorized|review|protected|budget|Unsupported|restricts access/.test(error.message);
    await finish(db,job,{error:String(error.message).slice(0,300),blocked});
    return {id:job.id,status:blocked?'blocked':'retry_or_failed',error:error.message};
  }
}
export async function runResearchBatch(db,{config=researchConfig(),maxJobs=30,readPage=createResearchReader(db,config)}={}) {
  if (!Number.isInteger(maxJobs) || maxJobs<1 || maxJobs>100) throw new Error('Invalid batch size');
  const lanes=['coverage','contact','qualification'],results=[];
  let remaining=maxJobs;
  async function slot(index) {
    while (remaining>0) {
      remaining--;
      let result=null;
      for (let n=0;n<lanes.length && !result;n++) result=await workOne(db,lanes[(index+n)%lanes.length],{config,readPage});
      if (!result) break;
      results.push(result);
    }
  }
  await Promise.all(Array.from({length:config.concurrency},(_,index)=>slot(index)));
  return results;
}
