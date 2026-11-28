import test from 'node:test';
import assert from 'node:assert/strict';
import {createAdmin} from '../server/admin.mjs';
const origin='https://www.premiereflow.com';
test('review queue, image bytes and decisions require owner session',async()=>{
 let reads=0;const admin=createAdmin({db:{query:async()=>{reads++;throw Error('Must not read');}},env:{},login:{authenticated:async()=>false}});
 for(const path of ['/admin/review','/admin/review-image?job=x'])assert.equal((await admin(new Request(origin+path))).status,401);
 assert.equal((await admin(new Request(origin+'/admin/review',{method:'POST',headers:{origin},body:''}))).status,401);
 assert.equal(reads,0);
});
test('cross-origin review POST is rejected even with an owner session',async()=>{
 let reads=0;const admin=createAdmin({db:{query:async()=>{reads++;}},env:{},login:{authenticated:async()=>true}});
 const response=await admin(new Request(origin+'/admin/review',{method:'POST',headers:{origin:'https://evil.example'},body:''}));
 assert.equal(response.status,403);assert.equal(reads,0);
});
