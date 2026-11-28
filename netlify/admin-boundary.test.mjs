import test from 'node:test';
import assert from 'node:assert/strict';
import {adminContext,adminPreviewOrigin} from './admin-boundary.mjs';
const env={PF_SITE_URL:'https://www.premiereflow.com',PF_DATA_AUTHORITY:'neon',PF_STORAGE_PROVIDER:'r2'};
const context={site:{id:'6713e63f-8767-4448-85bc-e6f10519ad8c',url:env.PF_SITE_URL},deploy:{context:'production',published:true}};
test('admin alternate host requires exact site, published deploy, production config',()=>{
 const req=new Request(adminPreviewOrigin+'/admin/api');
 assert.equal(adminContext(req,env,context).origin,adminPreviewOrigin);
 assert.equal(adminContext(req,env,{...context,site:{...context.site,url:'http://premiereflow.com'}}).origin,adminPreviewOrigin);
 for(const c of [{...context,site:{...context.site,id:'other'}},{...context,deploy:{context:'deploy-preview',published:true}},{...context,deploy:{context:'production',published:false}}])assert.equal(adminContext(req,env,c),null);
 assert.equal(adminContext(new Request('https://evil.netlify.app/admin'),env,context),null);
 assert.equal(adminContext(req,{...env,PF_DATA_AUTHORITY:'sheets'},context),null);
});
test('unpublished admin is pinned to provider deploy identity and exact immutable URL',()=>{
 const id='6afcea6c433b676e8015941a',url=`https://${id}--spectacular-paletas-1807b2.netlify.app`;
 const e={...env,PF_ADMIN_ENABLED:'true',DEPLOY_URL:url},c={...context,deploy:{id,context:'production',published:false}};
 assert.equal(adminContext(new Request(url+'/admin'),e,c).origin,url);
 for(const bad of [{...c,deploy:{...c.deploy,id:'000000000000000000000000'}},{...c,site:{id:'foreign'}},{...c,deploy:{...c.deploy,context:'deploy-preview'}}])assert.equal(adminContext(new Request(url+'/admin'),e,bad),null);
 assert.equal(adminContext(new Request(url+'/admin'),{...e,PF_ADMIN_ENABLED:'false'},c),null);
 assert.equal(adminContext(new Request('https://evil.example/admin'),e,c),null);
});
