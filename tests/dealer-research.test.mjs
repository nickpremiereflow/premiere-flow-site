import test from 'node:test';
import assert from 'node:assert/strict';
import {researchConfig,normalizeDomain,normalizePhone} from '../server/dealer-research.mjs';
import {discoveryMatrix,ctDealer,ctPageURL,apifyPageURL,pageContacts,inventoryEvidence,mappedDealer} from '../server/dealer-sources.mjs';

test('research has bounded workers, a three-minute contact budget and zero paid budget',()=>{
  const config=researchConfig();
  assert.equal(config.concurrency,3);assert.equal(config.contactBudgetMs,180000);assert.equal(config.dailyBudgetMicros,0);
  assert.throws(()=>researchConfig({concurrency:4}));assert.throws(()=>researchConfig({dailyBudgetMicros:NaN}));
  assert.throws(()=>researchConfig({domainIntervalMs:0}));assert.throws(()=>researchConfig({leaseMs:1000}));
});
test('matrix aligns custom query and geography, includes towns and counties and deduplicates',()=>{
  const result=discoveryMatrix({territories:[{kind:'city',name:'Wethersfield',region:'CT'},{kind:'county',name:'Hartford County',region:'CT'}],
    keywords:['used car dealer','Used car dealer','auto sales']});
  assert.equal(result.length,4);
  for(const row of result){assert.equal(row.input.businessType,'Custom');assert.ok(row.input.searchQuery.endsWith(row.input.location));assert.equal(row.input.verifyEmails,false);}
});
test('official registry preserves dealers without contact details and keeps licensing separate from active inventory',()=>{
  const row={license_type:'USED DEALER',license_num:'U1',business_name:'Dealer',business_address:'1 Main',city:'HARTFORD',state:'CT'};
  assert.equal(ctDealer({...row,license_type:'GENERAL REPAIRER'},'2026-11-17'),null);
  const dealer=ctDealer(row,'2026-11-17');assert.deepEqual(dealer.contacts,[]);assert.equal(dealer.activeInventory,undefined);
  assert.equal(ctDealer({...row,business_name:'Dealer DBA'},'2026-11-17').sourceRecord,dealer.sourceRecord);
  assert.notEqual(ctDealer({...row,business_address:'2 Main'},'2026-11-17').sourceRecord,dealer.sourceRecord);
});
test('dataset paging retains raw offsets and refuses credential-bearing identifiers',()=>{
  const url=new URL(ctPageURL({city:'Hartford',offset:100}));assert.equal(url.searchParams.get('$offset'),'100');
  const apify=new URL(apifyPageURL('dataset123',100));assert.equal(apify.searchParams.get('offset'),'100');assert.equal(apify.searchParams.has('clean'),false);
  assert.throws(()=>apifyPageURL('../secret'));assert.throws(()=>ctPageURL({city:'Hartford;DROP'}));
});
test('explicit export mappings preserve hard-to-contact leads and do not trust guessed contact ownership',()=>{
  const row=mappedDealer({title:'Independent Cars',email:'dealer@gmail.com'},{name:'title',email:'email'},
    {observedAt:'2026-11-17',sourceURL:'https://data.ct.gov'});
  assert.equal(row.contacts[0].ownershipSupported,false);assert.equal(row.website,undefined);
  assert.throws(()=>mappedDealer({unexpected:'Dealer'},{name:'title'},{}),/name field/);
});
test('official-page parser recovers published business Gmail, phone and manual contact routes',()=>{
  const result=pageContacts('<p>Contact sales at cars@gmail.com</p><form>Send a message</form><a href="mailto:owner@cars.com">Email</a><a href="tel:+1-555-222-3333">Call</a><a href="/contact">Contact</a><a href="https://facebook.com/cars">Profile</a><script>secret@elsewhere.com</script>', 'https://cars.com/');
  assert.ok(result.contacts.some(c=>c.value==='cars@gmail.com' && c.ownershipSupported));
  assert.ok(result.contacts.some(c=>c.kind==='phone'));assert.ok(result.contacts.some(c=>c.kind==='form'));
  assert.ok(result.contacts.some(c=>c.kind==='profile'));assert.ok(!result.contacts.some(c=>c.value==='secret@elsewhere.com'));
  assert.deepEqual(result.pages,['https://cars.com/contact']);
});
test('qualification keeps missing facts unknown and requires actual structured vehicle availability',()=>{
  assert.equal(inventoryEvidence('<h1>Best dealer</h1>','https://cars.com/','2026-11-17').activeInventory,null);
  const html='<script type="application/ld+json">'+JSON.stringify({'@type':'Car',name:'Cayman',url:'/inventory/cayman',offers:{availability:'https://schema.org/InStock'}})+'</script>';
  const evidence=inventoryEvidence(html,'https://cars.com/','2026-11-17');assert.equal(evidence.sample.length,1);assert.equal(evidence.totalInventory,null);assert.equal(evidence.photoReview,null);
  assert.equal(normalizeDomain('https://www.cars.com/stock'),'cars.com');assert.equal(normalizePhone('+1 (555) 222-3333'),'5552223333');
});

 test('third-party and malformed email links remain safe to review',()=>{
  const result=pageContacts('<p>Website by designer@vendor.com</p><a href="mailto:%ZZ">Bad link</a><a href="mailto:dealer@gmail.com">Contact sales</a>', 'https://cars.com/');
  assert.equal(result.contacts.find(c=>c.value==='designer@vendor.com').ownershipSupported,false);
  assert.equal(result.contacts.find(c=>c.value==='dealer@gmail.com').ownershipSupported,true);
  assert.equal(result.contacts.length,2);
});
