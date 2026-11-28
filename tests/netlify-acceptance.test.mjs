import test from 'node:test';
import assert from 'node:assert/strict';
import {acceptanceContext,forwardAcceptance} from '../netlify/acceptance-boundary.mjs';
import {engineConfiguration} from '../server/engine-configuration.mjs';
const id='6b000f3b2641acc872827bbe',origin=`https://${id}--spectacular-paletas-1807b2.netlify.app`;
const context={site:{id:'6713e63f-8767-4448-85bc-e6f10519ad8c'},deploy:{id,published:false,context:'production'},ip:'192.0.2.5'};
const env={PF_ACCEPTANCE_ENABLED:'true',PF_ACCEPTANCE_ORIGIN:origin,DATABASE_URL:'postgresql://live:password@ep-production.neon.tech/neondb?sslmode=require',PF_ACCEPTANCE_DATABASE_URL:'postgresql://test:password@ep-acceptance.neon.tech/neondb?sslmode=require',PF_ACCEPTANCE_DATABASE_HOST:'ep-acceptance.neon.tech',PF_ACCEPTANCE_ACCOUNT:'PF-fd4922ea-edcf-4c88-8d64-cdce403c21e2',PF_ACCEPTANCE_EMAIL:'nick+pf-purchase-20261110@premiereflow.com',PF_ACCEPTANCE_STRIPE_KEY:'rk_test_example',PF_ACCEPTANCE_STRIPE_WEBHOOK_SECRET:'whsec_acceptance',PF_ACCEPTANCE_STRIPE_ACCOUNT_ID:'acct_1TJRkSQ1gwBn4sp5',PF_ACCEPTANCE_STRIPE_PRICES:JSON.stringify({upgrade:'price_testSingle',partner:'price_testPartner',unlimited:'price_testUnlimited'}),PF_ACCEPTANCE_MAKE_ENGINE_URL:'https://hook.us2.make.com/acceptanceengine',PF_ACCEPTANCE_MAKE_SERVICES_URL:'https://hook.us2.make.com/acceptanceservices',PF_MAKE_ENGINE_URL:'https://hook.us2.make.com/productionengine',PF_MAKE_SERVICES_URL:'https://hook.us2.make.com/productionservices',PF_ACCEPTANCE_AUTH_SECRET:'a'.repeat(32),PF_ACCEPTANCE_CRON_SECRET:'c'.repeat(32),STRIPE_SECRET_KEY:'rk_live_neverUse',PF_INSTANTLY_API_KEY:'neverInherit',PF_PREVIEW_SERVICE_ACCESS:'oidc'};
Object.assign(env,{PF_R2_ACCOUNT_ID:'1'.repeat(32),PF_R2_BUCKET:'premiereflow-production-media',PF_R2_ACCESS_KEY_ID:'2'.repeat(32),PF_R2_SECRET_ACCESS_KEY:'3'.repeat(40),PF_ACCEPTANCE_R2_ACCOUNT_ID:'1'.repeat(32),PF_ACCEPTANCE_R2_BUCKET:'premiereflow-preview-media',PF_ACCEPTANCE_R2_ACCESS_KEY_ID:'4'.repeat(32),PF_ACCEPTANCE_R2_SECRET_ACCESS_KEY:'5'.repeat(40)});
const req=()=>new Request(origin+'/api/account');
test('exact immutable deployment maps only isolated credentials, test payments, preview storage and no OIDC',()=>{
 const selected=acceptanceContext(req(),env,context);assert.ok(selected);
 assert.equal(selected.env.DATABASE_URL,env.PF_ACCEPTANCE_DATABASE_URL);
 assert.equal(selected.env.STRIPE_SECRET_KEY,'rk_test_example');assert.equal(selected.env.PF_STRIPE_MODE,'test');
 assert.equal(selected.env.PF_INSTANTLY_API_KEY,undefined);assert.equal(selected.env.PF_PREVIEW_SERVICE_ACCESS,undefined);
 assert.equal(selected.env.VERCEL_ENV,'preview');assert.equal(selected.env.PF_SUBMISSIONS_ENABLED,'false');
 const e=engineConfiguration(selected.env,true);assert.equal(e.previewIdentity,false);assert.equal(e.acceptanceAccount,'PF-fd4922ea-edcf-4c88-8d64-cdce403c21e2');
});
test('published, foreign deployment, wrong origin and missing authorization fail closed',()=>{
 for(const c of [{...context,deploy:{...context.deploy,published:true}},{...context,site:{id:'foreign'}},{...context,deploy:{...context.deploy,id:'a'.repeat(24)}},{...context,deploy:{...context.deploy,context:'deploy-preview'}},{...context,ip:'invalid'}])assert.equal(acceptanceContext(req(),env,c),null);
 for(const change of [{PF_ACCEPTANCE_ENABLED:'false'},{PF_ACCEPTANCE_ORIGIN:'https://www.premiereflow.com'},{PF_ACCEPTANCE_ACCOUNT:''},{PF_ACCEPTANCE_EMAIL:'someone@example.com'}])assert.equal(acceptanceContext(req(),{...env,...change},context),null);
 assert.equal(acceptanceContext(new Request('https://www.premiereflow.com/api/account'),env,context),null);
});
test('live keys, shared database endpoint, weak secrets, reused Production workflows and wrong merchant are denied',()=>{
 for(const change of [{PF_ACCEPTANCE_STRIPE_KEY:'rk_live_bad'},{PF_ACCEPTANCE_DATABASE_URL:env.DATABASE_URL},{PF_ACCEPTANCE_DATABASE_URL:'postgresql://test:other@ep-production-pooler.neon.tech/other?sslmode=require',PF_ACCEPTANCE_DATABASE_HOST:'ep-production.neon.tech'},{PF_ACCEPTANCE_DATABASE_HOST:'ep-wrong.neon.tech'},{PF_ACCEPTANCE_STRIPE_PRICES:'{}'},{PF_ACCEPTANCE_AUTH_SECRET:'short'},{PF_ACCEPTANCE_MAKE_ENGINE_URL:env.PF_MAKE_ENGINE_URL},{PF_ACCEPTANCE_MAKE_SERVICES_URL:env.PF_MAKE_SERVICES_URL},{PF_ACCEPTANCE_STRIPE_ACCOUNT_ID:'acct_wrong'}])assert.equal(acceptanceContext(req(),{...env,...change},context),null);
});
test('raw callback body and cookies survive while spoofed proxy and OIDC headers are stripped',async()=>{
 let calls=0;const body='{"exact":"signed payload"}';
 const response=await forwardAcceptance(new Request(origin+'/api/stripe/webhook',{method:'POST',body,headers:{cookie:'session=private','stripe-signature':'signature','x-real-ip':'spoof','x-forwarded-for':'spoof','x-vercel-trusted-oidc-idp-token':'spoof'}}),context,env,async config=>async r=>{calls++;assert.equal(await r.text(),body);assert.equal(r.headers.get('cookie'),'session=private');assert.equal(r.headers.get('stripe-signature'),'signature');assert.equal(r.headers.get('x-real-ip'),context.ip);assert.equal(r.headers.get('x-forwarded-for'),null);assert.equal(r.headers.get('x-vercel-trusted-oidc-idp-token'),null);return new Response('ok');});
 assert.equal(response.status,200);assert.equal(calls,1);
 assert.equal((await forwardAcceptance(req(),context,{...env,PF_ACCEPTANCE_ENABLED:'false'},()=>{throw Error('must not create portal')})).status,503);
});

test('acceptance uploads use only the dedicated Preview bucket and credentials',()=>{
 const mapped=acceptanceContext(req(),env,context).env;
 assert.equal(mapped.PF_R2_BUCKET,'premiereflow-preview-media');
 assert.equal(mapped.PF_R2_ACCESS_KEY_ID,env.PF_ACCEPTANCE_R2_ACCESS_KEY_ID);
 assert.equal(mapped.PF_R2_SECRET_ACCESS_KEY,env.PF_ACCEPTANCE_R2_SECRET_ACCESS_KEY);
 for(const change of [{PF_ACCEPTANCE_R2_BUCKET:env.PF_R2_BUCKET},{PF_ACCEPTANCE_R2_BUCKET:''},{PF_ACCEPTANCE_R2_ACCOUNT_ID:''},{PF_ACCEPTANCE_R2_ACCESS_KEY_ID:''},{PF_ACCEPTANCE_R2_ACCESS_KEY_ID:env.PF_R2_ACCESS_KEY_ID},{PF_ACCEPTANCE_R2_SECRET_ACCESS_KEY:''},{PF_ACCEPTANCE_R2_SECRET_ACCESS_KEY:env.PF_R2_SECRET_ACCESS_KEY}]){
  assert.equal(acceptanceContext(req(),{...env,...change},context),null);
 }
});
