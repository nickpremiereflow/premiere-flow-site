import test from 'node:test';
import assert from 'node:assert/strict';
import {stripeStreams,verifiedCheckout} from '../server/admin-stripe-ledger.mjs';
import {offers} from '../server/offers.mjs';
import {integrationId} from '../server/payments.mjs';
test('new checkout reporting requires local verified purchase; historical links still work',()=>{
 const offer=offers.upgrade;
 const s={id:'cs_live_example',livemode:true,payment_link:null,currency:'usd',mode:'payment',amount_subtotal:3900,amount_total:3900,status:'complete',payment_status:'paid',created:1795000000,customer:'cus_example',payment_intent:'pi_example',metadata:{integration:integrationId},total_details:{amount_tax:0}};
 const lines={data:[{price:{id:offer.priceId,livemode:true,currency:'usd',unit_amount:3900},quantity:1,amount_subtotal:3900}],has_more:false};
 assert.equal(verifiedCheckout(s,lines),null);
 const local={session_id:s.id,price_id:offer.priceId,stripe_customer_id:s.customer,payment_intent_id:s.payment_intent};
 assert.ok(verifiedCheckout(s,lines,{local}));
 assert.equal(verifiedCheckout({...s,metadata:{}},lines,{local}),null);
 assert.throws(()=>verifiedCheckout(s,lines,{local:{...local,stripe_customer_id:'cus_other'}}));
 const old=offers.legacy_upgrade;
 assert.ok(verifiedCheckout({...s,payment_link:old.linkId,amount_subtotal:old.amount,amount_total:old.amount}, {data:[{...lines.data[0],price:{...lines.data[0].price,id:old.priceId,unit_amount:old.amount},amount_subtotal:old.amount}],has_more:false}));
});
test('only existing payment links produce provider link streams',async()=>{
 const streams=await stripeStreams({query:async()=>({rows:[]})},{},async()=>({}));
 const links=streams.filter(s=>s.name.startsWith('pf-link/'));
 assert.equal(links.length,4);
 for(const offer of Object.values(offers).filter(o=>!o.linkId)) assert.ok(!links.some(s=>s.name==='pf-link/'+offer.priceId));
});
