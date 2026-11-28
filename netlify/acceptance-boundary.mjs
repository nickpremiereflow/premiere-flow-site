import {isIP} from 'node:net';
import {acceptanceBuildOrigin} from './acceptance-deploy.mjs';
const site='6713e63f-8767-4448-85bc-e6f10519ad8c';
const acceptanceEmail='nick+pf-purchase-20261110@premiereflow.com';
const acceptanceAccount='PF-fd4922ea-edcf-4c88-8d64-cdce403c21e2';
const unavailable=()=>new Response('Acceptance is unavailable.',{status:503,headers:{'Cache-Control':'no-store'}});
function databaseIdentity(value){
 try{const u=new URL(value);if(!['postgres:','postgresql:'].includes(u.protocol)||!u.username||!u.password||u.searchParams.get('sslmode')!=='require'||!u.hostname.endsWith('.neon.tech'))return null;
 return {host:u.hostname.replace('-pooler.','.'),database:u.pathname};}catch{return null;}
}
function hook(value){try{const u=new URL(value);return u.protocol==='https:'&&u.hostname==='hook.us2.make.com'&&!u.username&&!u.password&&!u.search&&!u.hash&&u.pathname.length>10;}catch{return false;}}
// No request headers determine deployment identity. No Production fallback exists here.
export function acceptanceContext(request,env,context,{onReject=()=>{}}={}){
 const reject=reason=>{onReject(reason);return null};
 const id=context?.deploy?.id;
 if(env.PF_ACCEPTANCE_ENABLED!=='true'||context?.site?.id!==site||context.deploy?.published!==false||context.deploy.context!=='production'||! /^[a-f0-9]{24}$/.test(id||''))return reject('deployment identity');
 const origin=`https://${id}--spectacular-paletas-1807b2.netlify.app`;
 if(new URL(request.url).origin!==origin||(env.PF_ACCEPTANCE_ORIGIN||acceptanceBuildOrigin)!==origin||!isIP(context.ip||''))return reject('immutable origin or client IP');
 const separate=databaseIdentity(env.PF_ACCEPTANCE_DATABASE_URL),production=databaseIdentity(env.DATABASE_URL);
 if(!separate||!production||separate.host===production.host||separate.host!==env.PF_ACCEPTANCE_DATABASE_HOST)return reject('isolated database identity');
 if(env.PF_ACCEPTANCE_ACCOUNT!==acceptanceAccount||env.PF_ACCEPTANCE_EMAIL!==acceptanceEmail)return reject('test account identity');
 if(!/^(?:rk|sk)_test_[A-Za-z0-9]+$/.test(env.PF_ACCEPTANCE_STRIPE_KEY||''))return reject('test Stripe API key format');
 if(!/^whsec_[A-Za-z0-9]+$/.test(env.PF_ACCEPTANCE_STRIPE_WEBHOOK_SECRET||''))return reject('test Stripe webhook secret format');
 if(env.PF_ACCEPTANCE_STRIPE_WEBHOOK_SECRET===env.STRIPE_WEBHOOK_SECRET)return reject('test Stripe webhook secret reused by Production configuration');
 if(env.PF_ACCEPTANCE_STRIPE_ACCOUNT_ID!=='acct_1TJRkSQ1gwBn4sp5')return reject('test Stripe account');
 let prices;try{prices=JSON.parse(env.PF_ACCEPTANCE_STRIPE_PRICES);}catch{return reject('test Stripe prices JSON');}
 if(!['upgrade','partner','unlimited'].every(k=>/^price_[A-Za-z0-9]+$/.test(prices?.[k]||''))||new Set(Object.values(prices)).size!==3)return reject('test Stripe price identifiers');
 if(!hook(env.PF_ACCEPTANCE_MAKE_ENGINE_URL)||!hook(env.PF_ACCEPTANCE_MAKE_SERVICES_URL)||env.PF_ACCEPTANCE_MAKE_ENGINE_URL===env.PF_MAKE_ENGINE_URL||env.PF_ACCEPTANCE_MAKE_SERVICES_URL===env.PF_MAKE_SERVICES_URL)return reject('isolated Make destinations');
 if(!env.PF_ACCEPTANCE_AUTH_SECRET||env.PF_ACCEPTANCE_AUTH_SECRET.length<32||env.PF_ACCEPTANCE_AUTH_SECRET===env.BETTER_AUTH_SECRET||!env.PF_ACCEPTANCE_CRON_SECRET||env.PF_ACCEPTANCE_CRON_SECRET.length<32||env.PF_ACCEPTANCE_CRON_SECRET===env.CRON_SECRET)return reject('isolated authentication secrets');
 // A Preview runtime flag does not select a Preview bucket. Never inherit the
 // live bucket/key pair: CORS and credential scope must match isolated storage.
 if(!/^[a-f0-9]{32}$/.test(env.PF_ACCEPTANCE_R2_ACCOUNT_ID||'')||
    env.PF_ACCEPTANCE_R2_BUCKET!=='premiereflow-preview-media'||
    env.PF_ACCEPTANCE_R2_BUCKET===env.PF_R2_BUCKET||
    !/^[A-Za-z0-9]{20,128}$/.test(env.PF_ACCEPTANCE_R2_ACCESS_KEY_ID||'')||
    env.PF_ACCEPTANCE_R2_ACCESS_KEY_ID===env.PF_R2_ACCESS_KEY_ID||
    !env.PF_ACCEPTANCE_R2_SECRET_ACCESS_KEY||env.PF_ACCEPTANCE_R2_SECRET_ACCESS_KEY.length<32||
    env.PF_ACCEPTANCE_R2_SECRET_ACCESS_KEY===env.PF_R2_SECRET_ACCESS_KEY)return reject('isolated Preview storage');
 // Deliberately construct a whitelist. Never inherit live Stripe keys, production Make
 // destinations, broad CRM credentials, or Vercel transport identity from process.env.
 const mapped={VERCEL_ENV:'preview',VERCEL_URL:new URL(origin).host,PF_SITE_URL:origin,PF_DATA_AUTHORITY:'neon',PF_STORAGE_PROVIDER:'r2',PF_STRIPE_MODE:'test',PF_ENGINE_MODE:'neon_netlify_acceptance',PF_ENGINE_ACCEPTANCE_ACCOUNT:env.PF_ACCEPTANCE_ACCOUNT,PF_ACCEPTANCE_EMAIL:acceptanceEmail,
 DATABASE_URL:env.PF_ACCEPTANCE_DATABASE_URL,STRIPE_SECRET_KEY:env.PF_ACCEPTANCE_STRIPE_KEY,STRIPE_WEBHOOK_SECRET:env.PF_ACCEPTANCE_STRIPE_WEBHOOK_SECRET,PF_STRIPE_ACCOUNT_ID:env.PF_ACCEPTANCE_STRIPE_ACCOUNT_ID,PF_STRIPE_TEST_PRICES:JSON.stringify(prices),PF_STRIPE_WEBHOOK_ENABLED:'true',PF_CHECKOUT_ENABLED:'true',PF_SUBMISSIONS_ENABLED:env.PF_ACCEPTANCE_PROCESSING_ENABLED==='true'?'true':'false',
 BETTER_AUTH_SECRET:env.PF_ACCEPTANCE_AUTH_SECRET,CRON_SECRET:env.PF_ACCEPTANCE_CRON_SECRET,PF_MAKE_ENGINE_URL:env.PF_ACCEPTANCE_MAKE_ENGINE_URL,PF_MAKE_SERVICES_URL:env.PF_ACCEPTANCE_MAKE_SERVICES_URL};
 for(const k of ['ACCOUNT_ID','BUCKET','ACCESS_KEY_ID','SECRET_ACCESS_KEY'])mapped['PF_R2_'+k]=env['PF_ACCEPTANCE_R2_'+k];
 return {origin,env:mapped};
}
export async function forwardAcceptance(request,context,env,getAcceptancePortal){
 const selected=acceptanceContext(request,env,context);
 if(!selected||!new URL(request.url).pathname.startsWith('/api/'))return unavailable();
 const headers=new Headers(request.headers);
 for(const k of ['forwarded','x-forwarded-for','x-forwarded-host','x-forwarded-proto','x-real-ip','x-vercel-trusted-oidc-idp-token'])headers.delete(k);
 headers.set('x-real-ip',context.ip);
 return (await getAcceptancePortal(selected.env))(new Request(request,{headers}));
}
