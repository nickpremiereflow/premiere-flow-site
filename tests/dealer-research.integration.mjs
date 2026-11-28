// Uses an isolated in-memory PostgreSQL engine. Never reads DATABASE_URL.
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {registerSource,importBusiness,evidence,saveContact,verifyContact,importVerifications,linkParent,eligibility,qualifyBusiness,
  enqueue,claim,finish,reserveOperation,dispatchOperation,domainSlot,researchConfig,researchReport} from '../server/dealer-research.mjs';
import {workOne,runResearchBatch,createResearchReader} from '../server/dealer-workers.mjs';
const {PGlite}=await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const pg=new PGlite();
let tail=Promise.resolve();
async function acquire(){const previous=tail;let release;tail=new Promise(resolve=>{release=resolve;});await previous;return release;}
const query=async(...args)=>{const result=await pg.query(...args);return {...result,rowCount:result.rows.length || result.affectedRows || 0};};
const db={query:async(...args)=>{const release=await acquire();try{return await query(...args)}finally{release()}},
  connect:async()=>{const release=await acquire();return {query,release};}};
const source={id:'fixture',kind:'official_business',policyURL:'https://cars.com/permission',permissionBasis:'Isolated test fixture',
  reviewedAt:new Date().toISOString(),allowedOrigins:['https://cars.com'],enabled:true};
const stamp=new Date().toISOString();
const record=(id,overrides={})=>({name:'Cars '+id,sourceRecord:id,url:'https://cars.com/',observedAt:stamp,confidence:'fixture',...overrides});
let checks=0;
const passed=message=>{checks++;console.log('PASS '+message);};
try {
  for(const file of (await readdir(new URL('../migrations/',import.meta.url))).filter(x=>x.endsWith('.sql')).sort())
    await pg.exec(await readFile(new URL('../migrations/'+file,import.meta.url),'utf8'));
  await pg.exec(await readFile(new URL('../migrations/016-dealer-research.sql',import.meta.url),'utf8'));
  await registerSource(db,source);await registerSource(db,{...source,id:'second'});
  const first=await importBusiness(db,'fixture',record('1',{website:'https://cars.com',phone:'5552223333',address:'1 Main',city:'Hartford',region:'CT'}));
  assert.equal((await importBusiness(db,'fixture',record('1',{website:'https://cars.com',phone:'5552223333',address:'1 Main',city:'Hartford',region:'CT'}))).created,false);
  const different=await importBusiness(db,'fixture',record('2',{website:'https://cars.com',phone:'5552223333',address:'2 Main',city:'Hartford',region:'CT'}));
  assert.notEqual(first.id,different.id);
  const matched=await importBusiness(db,'second',record('else',{name:'Cars 1',website:'https://www.cars.com',address:'1 Main',city:'Hartford',region:'CT'}));
  assert.equal(matched.id,first.id);
  await importBusiness(db,'fixture',record('1',{name:'Cars DBA',address:'1 Main',city:'Hartford',region:'CT'}));
  const aliasMatch=await importBusiness(db,'second',record('alias',{name:'Cars DBA',address:'1 Main',city:'Hartford',region:'CT'}));
  assert.equal(aliasMatch.id,first.id);
  await importBusiness(db,'fixture',record('1',{name:'DBA Alternate Cars',address:'1 Main',city:'Hartford',region:'CT'}));
  const registryAlias=await importBusiness(db,'second',record('registry-alias',{name:'Alternate Cars',address:'1 Main',city:'Hartford',region:'CT'}));
  assert.equal(registryAlias.id,first.id);

  const parentProof=await evidence(db,different.id,'fixture',{sourceRecord:'relationship',url:'https://cars.com/locations',
    kind:'parent_relationship',observedAt:stamp,confidence:'official',evidence:{parentId:first.id}});
  await linkParent(db,different.id,first.id,parentProof);
  assert.equal((await db.query('SELECT parent_id FROM pf_research_business WHERE id=$1',[different.id])).rows[0].parent_id,first.id);
  const reverseProof=await evidence(db,first.id,'fixture',{sourceRecord:'bad-relationship',url:'https://cars.com/locations',
    kind:'parent_relationship',observedAt:stamp,confidence:'fixture',evidence:{parentId:different.id}});
  await assert.rejects(()=>linkParent(db,first.id,different.id,reverseProof),/cycle/);
  const noContact=await importBusiness(db,'fixture',record('3'));
  assert.ok(noContact.id);assert.equal((await db.query('SELECT count(*)::int n FROM pf_research_business')).rows[0].n,3);
  await assert.rejects(()=>importBusiness(db,'fixture',record('1',{address:'Elsewhere'})),/conflicting location/);
  passed('rerunnable migration, duplicate/webhook import, multisignal identity and separate shared-domain branches');

  const qualification=await evidence(db,first.id,'fixture',{sourceRecord:'q',url:'https://cars.com/inventory',kind:'qualification',observedAt:stamp,
    confidence:'official',evidence:{activeInventory:true,independent:true,sample:[{url:'https://cars.com/inventory/1',observedAt:stamp}]}});
  assert.ok(qualification);
  await saveContact(db,first.id,{kind:'email',value:'publicdealer@gmail.com',ownershipSupported:true},first.observation);
  const proof=await evidence(db,first.id,'fixture',{sourceRecord:'verify1',url:'https://cars.com/report',kind:'verification',observedAt:stamp,confidence:'provider',evidence:{status:'valid'}});
  const verification={status:'valid',provider:'fixture-verifier',at:stamp,evidenceId:proof};
  for(const status of ['unknown','invalid','catchall','unverifiable']) {
    await verifyContact(db,first.id,'publicdealer@gmail.com',{...verification,status});assert.equal((await eligibility(db,first.id)).ready,false);
  }
  await verifyContact(db,first.id,'publicdealer@gmail.com',verification);assert.equal((await eligibility(db,first.id)).ready,true);
  assert.equal((await qualifyBusiness(db,first.id)).state,'email_verified');
  await db.query("UPDATE pf_research_contact SET verified_at=now()-interval '8 days' WHERE business_id=$1",[first.id]);
  assert.equal((await eligibility(db,first.id)).ready,false);
  await verifyContact(db,first.id,'publicdealer@gmail.com',verification);
  await registerSource(db,{...source,id:'verifier',kind:'email_verifier'});
  const verificationEvent={sourceId:'verifier',runId:'one-run',sourceURL:'https://cars.com/verification',verifiedAt:stamp,
    records:[{email:'publicdealer@gmail.com',status:'catch_all'}]};
  await importVerifications(db,verificationEvent);await importVerifications(db,verificationEvent);
  assert.equal((await eligibility(db,first.id)).ready,false);
  assert.equal((await db.query("SELECT count(*)::int n FROM pf_research_observation WHERE source_id='verifier'")).rows[0].n,1);
  await verifyContact(db,first.id,'publicdealer@gmail.com',verification);
  await saveContact(db,noContact.id,{kind:'phone',value:'5554443333',ownershipSupported:true},noContact.observation);
  assert.equal((await qualifyBusiness(db,noContact.id)).fit,'unknown');
  passed('evidence retention, published Gmail ownership, separate verification, stale and invalid exclusion, unknown fit');

  await db.query("INSERT INTO pf_crm_contact(email,company,tier,hold_reason) VALUES('held@cars.com','Cars 2','A','Wednesday')");
  assert.equal((await eligibility(db,different.id)).reason,'existing_relationship_or_hold');
  await db.query("INSERT INTO pf_crm_contact(email,company) VALUES('history@cars.com','Cars 3')");
  await db.query("INSERT INTO pf_crm_message(identity,contact_email,mailbox,provider,provider_id,direction,sent_at,subject,body) VALUES('prior','history@cars.com','nick@joinpremiereflow.com','fixture','prior','received',now(),'Previous conversation','Private fixture')");
  assert.equal((await eligibility(db,noContact.id)).reason,'existing_relationship_or_hold');
  await db.query("DELETE FROM pf_crm_message WHERE identity='prior'");
  await db.query("INSERT INTO pf_crm_suppression(value,reason) VALUES('publicdealer@gmail.com','unsubscribe')");
  assert.equal((await eligibility(db,first.id)).reason,'suppressed');
  const holdJob=await enqueue(db,{lane:'contact',businessId:first.id,key:'held',payload:{}});
  assert.ok(holdJob);assert.equal((await workOne(db,'contact')).status,'blocked');
  await db.query("DELETE FROM pf_crm_suppression WHERE value='publicdealer@gmail.com'");
  await db.query("INSERT INTO pf_user(id,name,email) VALUES('research-user','Existing','publicdealer@gmail.com')");
  await db.query("INSERT INTO pf_customer(account_id,user_id,baseline_tier) VALUES('research-account','research-user','Starter')");
  assert.equal((await eligibility(db,first.id)).reason,'existing_customer');
  await db.query("UPDATE pf_customer SET display_name='Cars 3' WHERE account_id='research-account'");
  assert.equal((await eligibility(db,noContact.id)).reason,'existing_customer');
  await db.query("UPDATE pf_customer SET display_name=NULL WHERE account_id='research-account'");
  const domainHeld=await importBusiness(db,'fixture',record('held-domain',{name:'Different published name',website:'https://cars.com',address:'900 Branch St'}));
  assert.equal((await eligibility(db,domainHeld.id)).reason,'existing_relationship_or_hold');
  passed('opt-outs, Tier A holds, existing customers by contact/name/domain and pre-worker suppression');

  for(let i=0;i<5;i++) await enqueue(db,{lane:'coverage',key:'work'+i,payload:{}});
  const claims=await Promise.all(Array.from({length:5},()=>claim(db,'coverage')));
  const running=claims.filter(Boolean);assert.equal(running.length,3);assert.equal(new Set(running.map(x=>x.id)).size,3);
  await db.query("UPDATE pf_research_job SET lease_until=now()-interval '1 second' WHERE id=$1",[running[0].id]);
  const reclaimed=await claim(db,'coverage');assert.ok(reclaimed);assert.notEqual(reclaimed.lease_token,running[0].lease_token);
  await assert.rejects(()=>finish(db,running[0]),/lease lost/);
  for(const job of [...running.slice(1),reclaimed])await finish(db,job);
  await db.query("UPDATE pf_research_job SET status='completed' WHERE status='queued'");
  await enqueue(db,{lane:'contact',businessId:noContact.id,key:'contact1'});
  await enqueue(db,{lane:'qualification',businessId:noContact.id,key:'qualify1'});
  const exclusive=await claim(db,'contact');assert.equal(await claim(db,'qualification'),null);await finish(db,exclusive);
  assert.ok(await claim(db,'qualification'));
  await db.query("UPDATE pf_research_job SET status='completed' WHERE status='running'");
  passed('three global slots, atomic claims, expired lease recovery, stale-worker rejection and exclusive business research');

  await assert.rejects(()=>reserveOperation(db,{key:'unapproved',provider:'test',maxMicros:1}),/budget exhausted/);
  const paidConfig=researchConfig({dailyBudgetMicros:100});
  const reservation=await reserveOperation(db,{key:'paid',provider:'test',maxMicros:70},paidConfig);assert.equal(reservation.created,true);
  assert.equal((await reserveOperation(db,{key:'paid',provider:'test',maxMicros:70},paidConfig)).created,false);
  await assert.rejects(()=>reserveOperation(db,{key:'over',provider:'test',maxMicros:31},paidConfig),/budget exhausted/);
  let calls=0;
  await assert.rejects(()=>dispatchOperation(db,'paid',async()=>{calls++;throw new Error('Response lost after dispatch')}));
  await assert.rejects(()=>dispatchOperation(db,'paid',async()=>{calls++;return {costMicros:70}}));assert.equal(calls,1);
  await db.query("UPDATE pf_research_operation SET reserved_at=now()-interval '2 days' WHERE fingerprint='paid'");
  await assert.rejects(()=>reserveOperation(db,{key:'nextday',provider:'test',maxMicros:31},paidConfig),/budget exhausted/);
  assert.equal((await db.query("SELECT status FROM pf_research_operation WHERE fingerprint='paid'")).rows[0].status,'uncertain');
  passed('zero-spend default, aggregate daily budget, duplicate billing prevention and unresolved-cost reservation across midnight');

  assert.equal(await domainSlot(db,'example.com',3000),0);assert.ok(await domainSlot(db,'example.com',3000)>2000);
  let fetches=0;
  const reader=createResearchReader(db,researchConfig(),async(url,{beforeRequest})=>{
    await beforeRequest(new URL(url));fetches++;return {status:200,url,headers:{'content-type':'text/plain'},body:Buffer.from(url.endsWith('/robots.txt') ? 'User-agent: *\nAllow: /' : '<p>Dealer contact</p>')};
  });
  assert.equal((await reader('fixture','https://cars.com/contact')).cached,false);
  assert.equal((await reader('fixture','https://cars.com/contact')).cached,true);assert.equal(fetches,2);
  await assert.rejects(()=>reader('fixture','https://unapproved.com/'),/authorized/);
  await db.query("DELETE FROM pf_research_cache");
  const deniedReader=createResearchReader(db,researchConfig(),async url=>({status:200,url,headers:{'content-type':'text/plain'},body:Buffer.from('User-agent: *\nDisallow: /')}));
  await assert.rejects(()=>deniedReader('fixture','https://cars.com/contact'),/restricts access/);
  passed('cross-worker domain spacing, cache reuse and source-origin permission guard');

  const recovery=await importBusiness(db,'fixture',record('recovery',{website:'https://recoverycars.example'}));
  await evidence(db,recovery.id,'fixture',{sourceRecord:'qualified',url:'https://recoverycars.example/stock',observedAt:stamp,kind:'qualification',confidence:'official',
    evidence:{activeInventory:true,sample:[{url:'https://recoverycars.example/stock/1',observedAt:stamp}]}});
  await enqueue(db,{lane:'contact',businessId:recovery.id,key:'recover',payload:{sourceId:'fixture',url:'https://recoverycars.example/'}});
  const recovered=await workOne(db,'contact',{readPage:async(_source,url)=>({url,fetchedAt:stamp,body:'<a href="mailto:dealer@gmail.com">Contact</a><a href="tel:5552223333">Phone</a>'})});
  assert.equal(recovered.status,'completed');assert.equal(recovered.result.contactsObserved,2);
  assert.equal((await eligibility(db,recovery.id)).ready,false);
  assert.equal((await db.query('SELECT verification FROM pf_research_contact WHERE business_id=$1 AND kind=\'email\'',[recovery.id])).rows[0].verification,'unknown');
  passed('contact worker performs actual extraction without upgrading an unverified email');

  await registerSource(db,{...source,id:'registry',kind:'official_registry',allowedOrigins:['https://data.ct.gov']});
  await enqueue(db,{lane:'coverage',key:'pagination',payload:{adapter:'ct',sourceId:'registry',city:'Hartford',pageSize:1}});
  let pages=0;
  const result=await workOne(db,'coverage',{config:researchConfig({maxPages:1}),readPage:async()=>{pages++;return {fetchedAt:stamp,body:JSON.stringify([{license_type:'USED DEALER',license_num:'U9',business_name:'Registry Dealer',business_address:'9 Main',city:'HARTFORD',state:'CT'}])};}});
  assert.equal(result.result.complete,false);assert.equal(result.result.continuationQueued,true);
  await runResearchBatch(db,{maxJobs:5,readPage:async()=>{pages++;return {fetchedAt:stamp,body:'[]'};}});
  assert.equal(pages,2);
  const report=await researchReport(db);assert.equal(report.spend.outstanding_micros,70);assert.equal(report.spend.actual_micros,0);
  assert.ok(report.bySource.some(s=>s.id==='registry' && s.incremental_businesses===1 && s.incremental_qualified===0));
  assert.equal((await db.query('SELECT count(*)::int n FROM pf_command')).rows[0].n,0);
  assert.equal((await db.query('SELECT count(*)::int n FROM pf_crm_message')).rows[0].n,0);
  const {createAdmin}=await import('../server/admin.mjs');
  const req=new Request('https://www.premiereflow.com/admin?section=Research');
  assert.equal((await createAdmin({db,env:{},login:{authenticated:async()=>false}})(req)).status,401);
  assert.equal((await createAdmin({db,env:{},login:{authenticated:async()=>true}})(req)).status,200);
  passed('bounded raw pagination continuation, measured source yield and zero outbound messages');
  const {researchTick,APIFY_USER,DISCOVERY_ACTOR,CREDIT_REVIEW}=await import('../server/dealer-apify.mjs');
  const simulatedNow=Date.parse('2026-11-17T22:00:00Z'),realNow=Date.now;
  Date.now=()=>simulatedNow;
  try {
    const limits={limits:{maxMonthlyUsageUsd:5},current:{monthlyUsageUsd:1.4,activeActorJobCount:0},monthlyUsageCycle:{startAt:'2026-11-01',endAt:'2026-12-01'}};
    let starts=0;
    const api=async(path,options={})=>{
      if(path==='/actor-runs/'+CREDIT_REVIEW.referenceRun)return {id:CREDIT_REVIEW.referenceRun,userId:APIFY_USER,actId:DISCOVERY_ACTOR};
      if(path==='/users/me') return {id:APIFY_USER};
      if(path==='/users/me/limits') return limits;
      if(options.method==='POST'){starts++;return {id:'bounded1',userId:APIFY_USER,actId:DISCOVERY_ACTOR};}
      if(path==='/actor-runs/bounded1')return {id:'bounded1',userId:APIFY_USER,actId:DISCOVERY_ACTOR,status:'SUCCEEDED',usageTotalUsd:0.123456,finishedAt:'2026-11-17T21:00:00Z',defaultDatasetId:'dataset1'};
      if(path.startsWith('/datasets/dataset1/'))return [{name:'Bounded Dealer',category:'Used car dealer',address:'1 Main St, New Britain, CT 06051',website:'https://bounded.example'},
        {name:'Outside Dealer',category:'Used car dealer',address:'1 Main St, Miami, FL 33101',website:'https://outside.example'}];
      throw new Error('Unexpected fixture route');
    };
    const first=await researchTick(db,{}, {api,launch:true});assert.equal(first.status,'started');
    const second=await researchTick(db,{}, {api,launch:true});assert.equal(second.status,'settling');assert.equal(starts,1);
    assert.equal(second.rows,2);assert.equal(second.created,2);assert.equal(second.held,1);
    assert.equal((await db.query("SELECT count(*)::int n FROM pf_research_contact WHERE value LIKE '%bounded%' ")).rows[0].n,0);
    await db.query("UPDATE pf_research_operation SET result=jsonb_set(result,'{lastObservedAt}',to_jsonb('2026-11-17T21:00:00Z'::text)) WHERE provider='apify-bounded-v1'");
    const settled=await researchTick(db,{}, {api,launch:true});assert.equal(settled.status,'completed');assert.equal(settled.costUsd,0.123456);
    assert.equal((await researchTick(db,{}, {api,launch:true})).status,'held');assert.equal(starts,1);
    await db.query("DELETE FROM pf_research_operation WHERE provider='apify-bounded-v1'");
    const uncertainApi=async(path,options)=>{if(options?.method==='POST'){starts++;throw new Error('Connection lost');}return api(path,options);};
    await assert.rejects(()=>researchTick(db,{}, {api:uncertainApi,launch:true}),/Connection lost/);
    assert.equal((await researchTick(db,{}, {api:uncertainApi,launch:true})).status,'blocked');assert.equal(starts,2);
    assert.equal((await db.query('SELECT count(*)::int n FROM pf_command')).rows[0].n,0);
    passed('bounded Apify run: dedupe, business-first storage, out-of-territory hold, exact-cost settlement, daily limit and no ambiguous replay');
  } finally {Date.now=realNow;}
  console.log(JSON.stringify({checks,networkCalls:0,paidCalls:0,liveDatabaseWrites:0}));
} finally {await pg.close();}
