import Stripe from 'stripe';
import {offers} from './offers.mjs';
import {integrationId,stripeObjectId as id} from './payments.mjs';

export const reportingMerchant='acct_1TJRkHLrMwiluTIf';
const byPrice=new Map(Object.values(offers).map(o=>[o.priceId,o]));
const mismatch=()=>new Error('Payment reconciliation needs review');
const nonnegative=v=>Number.isSafeInteger(v)&&v>=0;
const date=v=>Number.isSafeInteger(v)&&v>0?new Date(v*1000).toISOString():null;
const list=(v)=>{if(!Array.isArray(v?.data)||typeof v.has_more!=='boolean'||(v.has_more&&!v.data.at(-1)?.id))throw mismatch();return v.data};
const one=v=>list(v).length===1&&!v.has_more?v.data[0]:null;

export function reportingClient(env,construct=(key)=>new Stripe(key,{apiVersion:'2026-09-30.endive',timeout:5000,maxNetworkRetries:0})){
  let client;
  return async()=>{
    if(env.PF_STRIPE_MODE!=='live'||env.PF_STRIPE_ACCOUNT_ID!==reportingMerchant)throw new Error('Wrong Stripe account');
    const key=env.PF_STRIPE_REPORTING_KEY;
    if(!/^rk_live_[A-Za-z\d]+$/.test(key||'')||key===env.STRIPE_SECRET_KEY)throw new Error('Read-only Stripe reporting access required');
    if(!client){const api=construct(key);if((await api.accounts.retrieve()).id!==reportingMerchant)throw new Error('Wrong Stripe account');client=api;}
    return client;
  };
}

export function verifiedCheckout(s,lines,{local,offer}={}){
  const line=one(lines),product=byPrice.get(line?.price?.id);
  if(!product || (offer&&offer.priceId!==product.priceId))return null;
  if(s.livemode!==true||!s.id?.startsWith('cs_live_')||line.price.livemode!==true||line.price.currency!=='usd'||
    line.price.unit_amount!==product.amount||line.quantity!==1||line.amount_subtotal!==product.amount||
    s.currency!=='usd'||s.mode!==product.mode||s.amount_subtotal!==product.amount||s.status!=='complete'||s.payment_status!=='paid')return null;
  if(!(product.linkId && id(s.payment_link)===product.linkId) && !(local&&s.metadata?.integration===integrationId))return null;
  const customer=id(s.customer)||null,sub=id(s.subscription)||null,pi=id(s.payment_intent)||null;
  if(local && (s.id!==local.session_id||local.price_id!==product.priceId||customer!==local.stripe_customer_id||
    sub!==(local.subscription_id||null)||pi!==(local.payment_intent_id||null)))throw mismatch();
  if((product.mode==='subscription'&&(!sub||!customer))||!date(s.created)||!nonnegative(s.amount_total))throw mismatch();
  const tax=s.total_details?.amount_tax;
  return {id:s.id,kind:'checkout',price:product.priceId,customer,sub,pi,status:'paid',gross:s.amount_total,
    sales:nonnegative(tax)&&tax<=s.amount_total?s.amount_total-tax:null,at:date(s.created)};
}

export function verifiedSubscription(s,anchor){
  const item=one(s.items);
  if(s.livemode!==true||s.id!==anchor.subscription_id||id(s.customer)!==anchor.stripe_customer_id)throw mismatch();
  if(!item||item.quantity!==1||id(item.price)!==anchor.price_id||item.price.livemode!==true||byPrice.get(anchor.price_id)?.mode!=='subscription')return null;
  return {id:s.id,kind:'subscription',price:anchor.price_id,customer:id(s.customer),sub:s.id,status:s.status,
    gross:0,at:date(s.created),through:date(item.current_period_end||s.current_period_end)};
}

export function verifiedInvoice(i,anchor){
  const sub=id(i.parent?.subscription_details?.subscription||i.subscription);
  if(i.livemode!==true||sub!==anchor.subscription_id||id(i.customer)!==anchor.stripe_customer_id)throw mismatch();
  const lines=list(i.lines);
  if(i.currency!=='usd'||!lines.length||i.lines.has_more||lines.some(l=>id(l.pricing?.price_details?.price||l.price)!==anchor.price_id))return null;
  const paid=i.status==='paid';
  // Customer balances and out-of-band payments cannot be attributed to this subscription by price alone.
  const hasBalanceAdjustment=[i.starting_balance,i.ending_balance,i.pre_payment_credit_notes_amount,i.post_payment_credit_notes_amount]
    .some(value=>value!=null && value!==0);
  if(hasBalanceAdjustment||i.paid_out_of_band||(paid&&i.amount_paid!==i.total))return null;
  const at=date(paid?i.status_transitions?.paid_at:i.created);
  if(!at||!nonnegative(i.amount_paid)||!nonnegative(i.amount_remaining))throw mismatch();
  return {id:i.id,kind:'invoice',price:anchor.price_id,customer:id(i.customer),sub,status:i.status,at,
    gross:i.amount_paid,remaining:i.amount_remaining,sales:paid&&i.amount_paid===i.total&&nonnegative(i.total_excluding_tax)?i.total_excluding_tax:null};
}

async function record(db,d){
  const r=await db.query(`INSERT INTO pf_stripe_report_document(id,merchant,kind,price_id,stripe_customer_id,subscription_id,
    payment_intent_id,status,gross,sales,remaining,occurred_at,paid_through,verified)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,true)
    ON CONFLICT(id) DO UPDATE SET status=excluded.status,gross=excluded.gross,sales=excluded.sales,remaining=excluded.remaining,
    occurred_at=excluded.occurred_at,paid_through=excluded.paid_through,verified=true,checked_at=now(),
    settlement_at=CASE WHEN pf_stripe_report_document.verified AND pf_stripe_report_document.gross=excluded.gross
      AND pf_stripe_report_document.status=excluded.status THEN pf_stripe_report_document.settlement_at END
    WHERE pf_stripe_report_document.merchant=excluded.merchant AND pf_stripe_report_document.kind=excluded.kind
    AND pf_stripe_report_document.price_id=excluded.price_id AND pf_stripe_report_document.stripe_customer_id IS NOT DISTINCT FROM excluded.stripe_customer_id
    AND pf_stripe_report_document.subscription_id IS NOT DISTINCT FROM excluded.subscription_id
    AND pf_stripe_report_document.payment_intent_id IS NOT DISTINCT FROM excluded.payment_intent_id RETURNING id`,
    [d.id,reportingMerchant,d.kind,d.price,d.customer,d.sub||null,d.pi||null,d.status,d.gross,d.sales??null,d.remaining??0,d.at,d.through||null]);
  if(!r.rowCount)throw mismatch();
}
async function markUnverified(db,id){await db.query('UPDATE pf_stripe_report_document SET verified=false,settlement_at=NULL,checked_at=now() WHERE id=$1',[id]);}
const pageOf=v=>({rows:list(v),cursor:v.has_more?v.data.at(-1).id:null,complete:!v.has_more});
const scopeOptions=(cursor,limit=10)=>({limit,...(cursor?{starting_after:cursor}:{})});

async function readCheckout(client,db,s,expected){
  if(s.status!=='complete'||s.payment_status!=='paid')return;
  const lines=await client.checkout.sessions.listLineItems(s.id,{limit:2});
  const recognized=verifiedCheckout(s,lines,expected);
  if(recognized)await record(db,recognized);else await markUnverified(db,s.id);
}
export async function stripeStreams(db,env,getClient=reportingClient(env)){
  const seeds=Object.values(offers).filter(offer=>offer.linkId).map(offer=>({name:'pf-link/'+offer.priceId,async load(cursor){
    const api=await getClient();return pageOf(await api.checkout.sessions.list({payment_link:offer.linkId,status:'complete',...scopeOptions(cursor)}));
  },async apply(client,s){if(id(s.payment_link)!==offer.linkId)throw mismatch();await readCheckout(await getClient(),client,s,{offer});}}));
  const checkout={name:'pf-report/checkout',async run(){
    const api=await getClient();
    const {rows}=await db.query(`SELECT p.* FROM pf_purchase p LEFT JOIN pf_stripe_report_document d ON d.id=p.session_id
      WHERE p.price_id=ANY($1::text[]) AND (d.checked_at IS NULL OR d.checked_at<now()-interval '1 day')
      ORDER BY d.checked_at NULLS FIRST,p.paid_at LIMIT 3`,[[...byPrice.keys()]]);
    for(const p of rows)await readCheckout(api,db,await api.checkout.sessions.retrieve(p.session_id),{local:p});
    return rows.length;
  }};
  const {rows:anchors}=await db.query(`SELECT DISTINCT subscription_id,stripe_customer_id,price_id FROM pf_stripe_report_document
    WHERE kind='checkout' AND verified AND subscription_id IS NOT NULL`);
  const streams=anchors.map(a=>({name:'pf-report-invoice/'+a.subscription_id,async load(cursor){
    const api=await getClient();const sub=verifiedSubscription(await api.subscriptions.retrieve(a.subscription_id),a);
    const page=pageOf(await api.invoices.list({subscription:a.subscription_id,customer:a.stripe_customer_id,...scopeOptions(cursor)}));
    page.rows.unshift({subscriptionRecord:sub,id:a.subscription_id});return page;
  },async apply(client,i){
    if(Object.hasOwn(i,'subscriptionRecord')){if(i.subscriptionRecord)await record(client,i.subscriptionRecord);else await markUnverified(client,i.id);return;}
    const d=verifiedInvoice(i,a);if(d)await record(client,d);else await markUnverified(client,i.id);
  }}));
  const settlement={name:'pf-report/settlement',async run(){
    const {rows}=await db.query(`SELECT * FROM pf_stripe_report_document WHERE verified AND status='paid' AND gross>0 AND
      (kind='invoice' OR (kind='checkout' AND subscription_id IS NULL)) AND (settlement_at IS NULL OR settlement_at<now()-interval '1 day')
      ORDER BY settlement_at NULLS FIRST,occurred_at LIMIT 2`);
    for(const doc of rows)await reconcileSettlement(db,await getClient(),doc);
    return rows.length;
  }};
  return [checkout,...seeds,...streams,settlement];
}

async function paymentCharges(api,doc){
  const allocations=[];
  if(doc.kind==='checkout')allocations.push({type:'payment_intent',id:doc.payment_intent_id,amount:Number(doc.gross)});
  else{
    const payments=await api.invoicePayments.list({invoice:doc.id,status:'paid',limit:100});
    if(list(payments).length===0||payments.has_more)throw mismatch();
    for(const p of payments.data){
      if(p.livemode!==true||id(p.invoice)!==doc.id||p.currency!=='usd'||p.status!=='paid'||!nonnegative(p.amount_paid))throw mismatch();
      allocations.push({type:p.payment.type,id:id(p.payment[p.payment.type]),amount:p.amount_paid});
    }
  }
  if(allocations.reduce((n,a)=>n+a.amount,0)!==Number(doc.gross))throw mismatch();
  const result=[];
  for(const a of allocations){
    let ch;
    if(!a.id)throw mismatch();
    if(a.type==='charge')ch=await api.charges.retrieve(a.id,{expand:['balance_transaction']});
    else if(a.type==='payment_intent'){
      const found=await api.charges.list({payment_intent:a.id,limit:100,expand:['data.balance_transaction']});
      const paid=list(found).filter(v=>v.paid&&v.captured&&v.status==='succeeded'&&id(v.payment_intent)===a.id);
      if(found.has_more||paid.length!==1)throw mismatch();
      ch=paid[0];
    }else throw mismatch();
    if(ch.livemode!==true||ch.paid!==true||ch.status!=='succeeded'||ch.captured!==true||ch.currency!=='usd'||
      (id(ch.customer)||null)!==doc.stripe_customer_id||ch.amount_captured!==a.amount||
      (a.type==='charge'&&ch.id!==a.id)||result.some(v=>v.id===ch.id))throw mismatch();
    result.push(ch);
  }
  return result;
}
export function verifiedPosting(obj,kind,amount){
  const tx=obj.balance_transaction;
  if(!tx?.id||id(tx.source)!==obj.id||tx.currency!=='usd'||tx.amount!==amount||!Number.isSafeInteger(tx.fee)||
    !date(tx.created)||tx.net!==tx.amount-tx.fee)throw mismatch();
  return [tx.id,obj.id,kind,amount,tx.fee,date(tx.created)];
}
export async function reconcileSettlement(db,api,doc){
  const postings=[];
  for(const ch of await paymentCharges(api,doc)){
    postings.push(verifiedPosting(ch,'charge',ch.amount_captured));
    const refundPage=await api.refunds.list({charge:ch.id,limit:100,expand:['data.balance_transaction']});
    const refunds=list(refundPage);if(refundPage.has_more)throw mismatch();
    let total=0;
    for(const r of refunds){
      if(id(r.charge)!==ch.id||r.currency!=='usd'||!nonnegative(r.amount))throw mismatch();
      if(r.status!=='succeeded')continue;
      postings.push(verifiedPosting(r,'refund',-r.amount));total+=r.amount;
    }
    if(total!==ch.amount_refunded)throw mismatch();
  }
  for(const [tx,source,kind,amount,fee,at] of postings){
    const saved=await db.query(`INSERT INTO pf_stripe_report_posting(balance_tx,document_id,source_id,kind,amount,fee,occurred_at)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(balance_tx) DO UPDATE SET fee=excluded.fee
      WHERE pf_stripe_report_posting.document_id=excluded.document_id AND pf_stripe_report_posting.source_id=excluded.source_id
      AND pf_stripe_report_posting.kind=excluded.kind AND pf_stripe_report_posting.amount=excluded.amount RETURNING balance_tx`,[tx,doc.id,source,kind,amount,fee,at]);
    if(!saved.rowCount)throw mismatch();
  }
  await db.query('UPDATE pf_stripe_report_document SET settlement_at=now() WHERE id=$1',[doc.id]);
}
