import test from 'node:test';
import assert from 'node:assert/strict';
import {createAdmin} from '../server/admin.mjs';
const origin='https://6b000f3b2641acc872827bbe--spectacular-paletas-1807b2.netlify.app';
test('acceptance admin permits only owner review/auth routes, not finance/outreach sync or writes',async()=>{
 let reads=0,queries=[];
 const db={query:async sql=>{queries.push(sql);return {rows:[]};}};
 const handler=createAdmin({db,env:{},origin,reviewOnly:true,login:{authenticated:async()=>true},read:()=>{reads++;throw Error('must not read business reports')},sync:()=>{throw Error('must not sync')}});
 for(const path of ['/admin/api','/admin/refresh','/admin/contact','/admin/finance.csv','/admin/expense','/admin/connect-mailbox','/admin/feedback','/admin/asset']){
  const r=await handler(new Request(origin+path,{method:'POST',headers:{origin}}));assert.equal(r.status,404,path);
 }
 assert.equal(queries.length,0);assert.equal(reads,0);
 const r=await handler(new Request(origin+'/admin?section=Finances&code=old'));assert.equal(r.status,303);assert.equal(r.headers.get('location'),origin+'/admin/review');assert.equal(reads,0);assert.ok(queries.every(q=>q.includes('pf_image_review')));
});
test('acceptance review remains inaccessible without authenticated owner session',async()=>{
 const handler=createAdmin({db:{query:()=>{throw Error('no DB read')}},env:{},origin,reviewOnly:true,login:{authenticated:async()=>false}});
 for(const path of ['/admin','/admin/review','/admin/review-image'])assert.equal((await handler(new Request(origin+path))).status,401);
});

test('review queue and image lookup bind acceptance account; other-job decision fails before writes',async()=>{
 const {reviewPage,reviewImage,reviewDecision}=await import('../server/admin-review.mjs');let calls=[];
 const db={query:async(sql,values)=>{calls.push({sql,values});return {rows:[]}}};
 await reviewPage(db,new URLSearchParams(),'PF-controlled');assert.match(calls[0].sql,/j.account_id=\$2/);assert.equal(calls[0].values[1],'PF-controlled');
 await assert.rejects(()=>reviewImage(db,{read:()=>{throw Error('must not fetch')}},new URLSearchParams({side:'source',job:'other',attempt:'1',ordinal:'0'}),'PF-controlled'),/not found/);
 assert.match(calls[1].sql,/o.account_id=\$5/);assert.equal(calls[1].values[4],'PF-controlled');
 const c={query:async(sql)=>{calls.push({sql});return sql.startsWith('SELECT account_id')?{rows:[{account_id:'PF-other'}]}:{rows:[]}},release(){}};
 await assert.rejects(()=>reviewDecision({connect:async()=>c},{decision:'REJECTED',attempt:1,ordinal:0,jobId:'other'},'PF-controlled'),/not found/);
 assert.ok(!calls.some(c=>/^(INSERT|UPDATE)/.test(c.sql)));
});

test('unpublished deploy enters isolated admin even without optional origin environment variable',async()=>{
 const {readFile}=await import('node:fs/promises');
 const source=await readFile(new URL('../netlify/functions/business-admin.mjs',import.meta.url),'utf8');
 const code=source.replace(/^import .*;$/gm,'').replace('export const config','const config').replace('export default async function','return async function');
 let isolated=0;
 const entry=new Function('acceptanceAdmin','adminContext','liveAdmin','safeError',code)(async()=>{isolated++;return new Response('Acceptance admin is unavailable.',{status:503})},()=>{throw Error('Production branch reached')},()=>{throw Error('Production branch reached')},e=>{throw e});
 const response=await entry(new Request(origin+'/admin'),{deploy:{published:false}});
 assert.equal(response.status,503);
 assert.equal(await response.text(),'Acceptance admin is unavailable.');
 assert.equal(isolated,1);
});
