// Offline provider fixtures exercise the actual signature verification, customer
// provisioning, purchase ledger and entitlement code against isolated PostgreSQL.
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
import Stripe from 'stripe';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {createPayments} from '../server/payments.mjs';
import {paymentLedger,entitlement} from '../server/ledger.mjs';
import {customerService} from '../server/customers.mjs';
import {offers} from '../server/offers.mjs';
import {crmData} from '../server/admin-data.mjs';
const pg=new PGlite();
const query=async(...a)=>{const r=await pg.query(...a);return {...r,rowCount:r.rows.length||r.affectedRows||0};};
const db={query,connect:async()=>({query,release(){}})};
for(const f of (await readdir(new URL('../migrations/',import.meta.url))).filter(f=>f.endsWith('.sql')).sort())await pg.exec(await readFile(new URL('../migrations/'+f,import.meta.url),'utf8'));
const bridge=()=>{throw Error('Unexpected external service');};
const customers=customerService(db,bridge,{applicationData:true}),ledger=paymentLedger(db,bridge,offers,{applicationData:true});
const invitations=[],checkouts=[];
let currentKey='upgrade',paid=true;
const secret='whsec_offline_fixture',account='acct_offline_fixture';
const period=Math.floor(Date.now()/1000)+86400*30;
const invoice=()=>({id:'in_fixture',livemode:false,status:'paid',paid:true,amount_paid:49900,parent:{subscription_details:{subscription:'sub_fixture'}},lines:{data:[{pricing:{price_details:{price:offers.unlimited.priceId}},period:{end:period}}]}});
let subscriptionStatus='active';
const client={webhooks:Stripe.webhooks,accounts:{retrieve:async()=>({id:account})},
 prices:{retrieve:async id=>{const o=Object.values(offers).find(o=>o.priceId===id);return {id,active:true,livemode:false,currency:'usd',unit_amount:o.amount,...(o.mode==='subscription'?{recurring:{interval:'month',interval_count:1}}:{})};}},
 checkout:{sessions:{create:async input=>{checkouts.push(input);return {url:'https://checkout.stripe.com/c/pay/cs_test_fixture'};},retrieve:async()=>({id:'cs_test_'+currentKey,livemode:false,status:'complete',payment_status:paid?'paid':'unpaid',mode:offers[currentKey].mode,currency:'usd',amount_subtotal:offers[currentKey].amount,customer:'cus_fixture',customer_details:{email:'customer@example.test',name:'Fixture'},metadata:{integration:'pfsecure'},created:Math.floor(Date.now()/1000),...(currentKey==='unlimited'?{subscription:'sub_fixture',invoice:'in_fixture'}:{})}),listLineItems:async()=>({data:[{quantity:1,amount_subtotal:offers[currentKey].amount,price:{id:offers[currentKey].priceId,currency:'usd',unit_amount:offers[currentKey].amount}}],has_more:false})}},
 invoices:{retrieve:async()=>invoice()},subscriptions:{retrieve:async()=>({id:'sub_fixture',customer:'cus_fixture',livemode:false,status:subscriptionStatus,items:{data:[{quantity:1,price:{id:offers.unlimited.priceId}}]},latest_invoice:invoice()})}};
const payments=createPayments({secretKey:'rk_test_fixture',webhookSecret:secret,accountId:account,live:false,catalog:offers,baseURL:'https://example.test',client,customers,store:ledger,deliver:id=>ledger.deliverPurchase(id,async(c,e)=>{invitations.push({id,account:c.account_id,tier:e.tier});})});
async function webhook(type='checkout.session.completed',signatureSecret=secret){
 const payload=JSON.stringify({id:'evt_'+currentKey+'_'+type.replaceAll('.',''),type,livemode:false,data:{object:{id:type.startsWith('customer.subscription')?'sub_fixture':'cs_test_'+currentKey}}});
 return payments.webhook(new Request('https://example.test/api/stripe/webhook',{method:'POST',headers:{'stripe-signature':Stripe.webhooks.generateTestHeaderString({payload,secret:signatureSecret})},body:payload}));
}
await assert.rejects(()=>webhook(undefined,'wrong'),e=>e.status===400);
paid=false;await webhook();assert.equal((await query('SELECT count(*)::int n FROM pf_customer')).rows[0].n,0);paid=true;
for(const [key,amount,credits] of [['upgrade',3900,1],['partner',29900,11],['unlimited',49900,11]]){
 currentKey=key;await payments.checkout(key);
 assert.equal(checkouts.at(-1).line_items[0].price,offers[key].priceId);assert.equal(offers[key].amount,amount);
 await webhook();await webhook();await webhook('checkout.session.async_payment_succeeded');
 assert.equal((await query('SELECT count(*)::int n FROM pf_customer')).rows[0].n,1);
 assert.equal((await query('SELECT count(*)::int n FROM pf_membership')).rows[0].n,1);
 assert.equal((await query('SELECT available FROM pf_credit_balance')).rows[0].available,credits);
}
assert.equal(invitations.length,3);assert.equal((await query('SELECT count(*)::int n FROM pf_purchase')).rows[0].n,3);
const buyer=(await query('SELECT * FROM pf_customer')).rows[0];
await assert.rejects(()=>customers.resolvePaidPurchase({customerId:'cus_fixture',accountId:'PF-foreign',email:'other@example.test'}),/ownership conflict/);
subscriptionStatus='canceled';await webhook('customer.subscription.deleted');
const subs=(await query('SELECT * FROM pf_subscription')).rows;
assert.equal(entitlement(buyer,[],subs,offers,Date.now()).tier,'Unlimited');
assert.notEqual(entitlement(buyer,[],subs,offers,(period+1)*1000).tier,'Unlimited');
// Existing admin queries work with new prices and distinguish missing sync data.
for(const section of ['Overview','Customers','Finances','Outreach','Operations','Settings'])assert.ok(await crmData(db,section));
console.log('PASS: $39/$299/$499 checkout mapping; signed-webhook lookup; unpaid/forged rejection; one customer; exact 1+10 credits; repeated event/session idempotency; one setup delivery per purchase; foreign-account rejection; cancellation retains paid period then expires; existing admin sections execute against current schema.');
await pg.close();
