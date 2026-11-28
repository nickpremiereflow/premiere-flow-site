import test from 'node:test';
import assert from 'node:assert/strict';
import {apifyClient,freeCreditGate,discoveryInput,discoveryRecord,APIFY_USER,DISCOVERY_ACTOR,CREDIT_REVIEW,reviewedCreditGate} from '../server/dealer-apify.mjs';
const now=Date.parse('2026-11-17T20:00:00Z');
const limits={limits:{maxMonthlyUsageUsd:5},current:{monthlyUsageUsd:1.4,activeActorJobCount:0},monthlyUsageCycle:{startAt:'2026-11-01T00:00:00Z',endAt:'2026-11-30T23:59:59.999Z'}};
test('Apify spending fails closed for paid limits, unknown usage, exhausted allowance, wrong owner and next period',()=>{
 assert.equal(freeCreditGate({id:APIFY_USER},limits,now).remainingUsd,3.6);
 for(const variant of [{...limits,limits:{maxMonthlyUsageUsd:50}},{...limits,current:{monthlyUsageUsd:4.1,activeActorJobCount:0}},
 {...limits,current:{monthlyUsageUsd:1,activeActorJobCount:1}},{...limits,current:{}},{...limits,monthlyUsageCycle:{}}])
 assert.throws(()=>freeCreditGate({id:APIFY_USER},variant,now));
 assert.throws(()=>freeCreditGate({id:'wrong'},limits,now));assert.throws(()=>freeCreditGate({id:APIFY_USER},limits,Date.parse('2026-12-01')));
});
test('discovery targeting is bounded and expensive enrichment stays off',()=>{
 assert.deepEqual(discoveryInput('New Britain'),{businessType:'Custom',location:'New Britain, CT',searchQuery:'independent used car dealerships in New Britain, CT',maxResults:6,enrichEmails:false,verifyEmails:false,enrichSocials:false});
 assert.throws(()=>discoveryInput('Miami'));
 const row=discoveryRecord({name:'Dealer',address:'1 Main St, New Britain, CT 06051',website:'https://example.com',email:'unverified@example.com'}, {id:'run',finishedAt:new Date(now).toISOString()});
 assert.equal(row.city,'New Britain');assert.deepEqual(row.contacts,[]);
});
test('provider credential cannot follow redirects or leave the approved API',async()=>{
 const requests=[];const api=apifyClient('apify_api_fixture',async(url,options)=>{requests.push({url,options});return {ok:true,json:async()=>({data:{id:'one'}})};});
 await api('/users/me');assert.equal(requests[0].options.redirect,'error');
 assert.equal(requests[0].options.headers.Authorization,'Bearer apify_api_fixture');
 await assert.rejects(()=>api('//other.example/test'),/Unapproved/);
 await assert.rejects(()=>api('/users/me/limits',{method:'POST'}),/Unapproved Apify write/);
});

test('scoped connection uses an expiring single-run billing review and verifies owner',()=>{
 const run={id:CREDIT_REVIEW.referenceRun,userId:APIFY_USER,actId:DISCOVERY_ACTOR};
 assert.equal(reviewedCreditGate(run,Date.parse('2026-11-17T22:00:00Z')).remainingUsd,3.6);
 assert.throws(()=>reviewedCreditGate({...run,userId:'other'},Date.parse('2026-11-17T22:00:00Z')));
 assert.throws(()=>reviewedCreditGate(run,Date.parse('2026-11-18T02:00:00Z')));
});
