import test from 'node:test';
import assert from 'node:assert/strict';
import Stripe from 'stripe';
import {createPortal} from '../server/portal.mjs';
import {createPayments} from '../server/payments.mjs';
import {offers} from '../server/offers.mjs';
const origin='https://6b000f3b2641acc872827bbe--spectacular-paletas-1807b2.netlify.app';
test('acceptance checkout rejects anonymous and other accounts without calling Stripe',async()=>{
 let calls=0;const handler=createPortal({auth:{api:{getSession:async({headers})=>headers.get('cookie')?{user:{id:headers.get('cookie')}}:null}},repository:{rateLimit:async()=>{},findByUserId:async id=>({accountId:id,email:'nick@premiereflow.com'})},baseURL:origin,payments:{checkout:async()=>{calls++;return Response.json({ok:true})}},acceptanceAccount:'PF-controlled',checkoutEnabled:true});
 for(const cookie of ['', 'PF-other','PF-controlled']){
  const r=await handler(new Request(origin+'/api/checkout',{method:'POST',headers:{origin,cookie,'content-type':'application/json'},body:'{"offer":"upgrade"}'}));assert.equal(r.status,cookie==='PF-controlled'?200:403);
 }assert.equal(calls,1);
});
test('test payment for wrong email/account cannot provision or grant credits',async()=>{
 const secret='whsec_fixture',session={id:'cs_test_acceptance',status:'complete',payment_status:'paid',livemode:false,mode:'payment',currency:'usd',amount_subtotal:3900,customer:'cus_fixture',customer_details:{email:'other@example.com'},metadata:{integration:'pfsecure',accountId:'PF-controlled'},created:1793592000};let writes=0;
 const client={webhooks:Stripe.webhooks,accounts:{retrieve:async()=>({id:'acct_test'})},checkout:{sessions:{retrieve:async()=>session,listLineItems:async()=>({data:[{quantity:1,amount_subtotal:3900,price:{id:offers.upgrade.priceId,currency:'usd',unit_amount:3900}}],has_more:false})}}};
 const p=createPayments({secretKey:'rk_test_fixture',webhookSecret:secret,accountId:'acct_test',live:false,catalog:offers,baseURL:origin,client,acceptanceAccount:'PF-controlled',acceptanceEmail:'nick+pf-purchase-20261110@premiereflow.com',customers:{resolvePaidPurchase:async()=>{writes++;return {}}},store:{recordPurchase:async()=>{writes++}},deliver:async()=>{writes++}});
 async function call(){const payload=JSON.stringify({id:'evt_test',type:'checkout.session.completed',livemode:false,data:{object:session}});return p.webhook(new Request(origin+'/api/stripe/webhook',{method:'POST',body:payload,headers:{'stripe-signature':Stripe.webhooks.generateTestHeaderString({payload,secret})}}));}
 await assert.rejects(call, /identity mismatch/);assert.equal(writes,0);
 session.customer_details.email='nick+pf-purchase-20261110@premiereflow.com';session.metadata.accountId='PF-other';await assert.rejects(call,/identity mismatch/);assert.equal(writes,0);
});
