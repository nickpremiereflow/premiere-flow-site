import {HttpError} from './http.mjs';

// Each dimension stays in cents and USD until presentation. A recurring checkout and
// its first invoice describe the same sale. Subscription revenue comes exclusively from invoices.
export const receipts = `WITH receipts AS (
  SELECT p.account_id,p.stripe_customer_id,p.session_id AS reference,p.paid_at AS at,'Checkout' AS kind,
    p.amount_cents AS gross,p.sales_ex_tax_cents AS sales,p.refunded
  FROM pf_report_purchases p WHERE p.subscription_id IS NULL
  UNION ALL
  SELECT i.account_id,i.stripe_customer_id,i.invoice_id,i.paid_at,'Subscription invoice',i.amount_paid,i.total_excluding_tax,
    coalesce((SELECT -sum(x.amount) FROM pf_stripe_report_posting x WHERE x.document_id=i.invoice_id AND x.kind='refund'),0)>=i.amount_paid
  FROM pf_report_invoices i WHERE i.status='paid' AND i.amount_paid>0
) `;
export function day(input) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input||'')) throw new HttpError(400,'Choose a valid calendar date.');
  const parsed=new Date(input+'T12:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0,10)!==input) throw new HttpError(400,'Choose a valid calendar date.');
  return input;
}
export function period(params,now=new Date()) {
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Los_Angeles',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  const from=day(params.get('from')||today.slice(0,8)+'01'),to=day(params.get('to')||today);
  if (from>to) throw new HttpError(400,'The end date must be on or after the start date.');
  return {from,to,today};
}
export const providers=['Gemini','Anthropic','Make','Apify','Instantly','Netlify','Vercel','Cloudflare R2','Neon','Domains','Google Workspace','Stripe','Other'];
export const categories=['Production','Software','Payment fees','Other'];
export const financeLedger=receipts+`, entries AS (
  SELECT (r.at AT TIME ZONE 'America/Los_Angeles')::date AS date,r.kind,'Stripe' AS provider,
    'Receipt' AS basis,r.gross AS cents,r.reference,NULL::uuid AS entry_id,NULL::uuid AS job_id,
    NULL::int AS version,r.sales AS sales_cents,r.refunded FROM receipts r
  UNION ALL
  SELECT (x.occurred_at AT TIME ZONE 'America/Los_Angeles')::date,'Refund','Stripe','Refund',x.amount,x.source_id,NULL,NULL,NULL,NULL,false
  FROM pf_stripe_report_posting x JOIN receipts r ON r.reference=x.document_id WHERE x.kind='refund'
  UNION ALL
  SELECT (x.occurred_at AT TIME ZONE 'America/Los_Angeles')::date,'Stripe processing fee','Stripe','Verified fee',-x.fee,x.balance_tx,NULL,NULL,NULL,NULL,false
  FROM pf_stripe_report_posting x JOIN receipts r ON r.reference=x.document_id WHERE x.fee<>0
  UNION ALL
  SELECT service_date,category,provider,basis,-amount_cents,reference,entry_id,job_id,version,NULL,false FROM pf_founder_expense
    WHERE NOT (provider='Stripe' AND category='Payment fees' AND EXISTS(SELECT 1 FROM pf_stripe_report_posting x WHERE x.balance_tx=pf_founder_expense.reference))

) `;
const overviewSql=financeLedger+`SELECT
  coalesce(sum(sales_cents) FILTER(WHERE basis='Receipt' AND date=$3),0) AS today_sales,
  coalesce(sum(sales_cents) FILTER(WHERE basis='Receipt' AND date BETWEEN date_trunc('month',$3::date)::date AND $3),0) AS month_sales,
  coalesce(sum(sales_cents) FILTER(WHERE basis='Receipt'),0) AS lifetime_sales,
  count(*) FILTER(WHERE basis='Receipt' AND sales_cents IS NULL) AS incomplete_sales,
  coalesce(-sum(cents) FILTER(WHERE basis IN ('Paid','Verified fee') AND date=$3),0) AS today_spent,
  count(*) FILTER(WHERE basis IN ('Paid','Verified fee') AND date=$3) AS today_cost_entries,
  coalesce(-sum(cents) FILTER(WHERE basis IN ('Paid','Verified fee') AND date BETWEEN date_trunc('month',$3::date)::date AND $3),0) AS month_spent,
  count(*) FILTER(WHERE basis IN ('Paid','Verified fee') AND date BETWEEN date_trunc('month',$3::date)::date AND $3) AS month_cost_entries,
  coalesce(sum(cents) FILTER(WHERE basis='Receipt' AND date BETWEEN $1 AND $2),0) AS gross,
  coalesce(sum(sales_cents) FILTER(WHERE basis='Receipt' AND date BETWEEN $1 AND $2),0) AS sales,
  count(*) FILTER(WHERE basis='Receipt' AND date BETWEEN $1 AND $2 AND sales_cents IS NULL) AS period_unresolved,
  coalesce(-sum(cents) FILTER(WHERE basis IN ('Paid','Verified fee') AND date BETWEEN $1 AND $2),0) AS spent,
  coalesce(-sum(cents) FILTER(WHERE basis='Estimate' AND date BETWEEN $1 AND $2),0) AS estimated_cost,
  count(*) FILTER(WHERE basis IN ('Paid','Verified fee','Estimate') AND date BETWEEN $1 AND $2) AS cost_entries,
  count(*) FILTER(WHERE basis IN ('Paid','Verified fee') AND date BETWEEN $1 AND $2) AS paid_entries,
  -sum(cents) FILTER(WHERE kind='Production' AND basis IN ('Paid','Verified fee','Estimate') AND date BETWEEN $1 AND $2) AS direct_cost,
  count(*) FILTER(WHERE kind='Production' AND basis IN ('Paid','Verified fee','Estimate') AND date BETWEEN $1 AND $2) AS direct_entries,
  -sum(cents) FILTER(WHERE basis='Verified fee' AND date BETWEEN $1 AND $2) AS recorded_fees,
  -sum(cents) FILTER(WHERE basis='Refund' AND date BETWEEN $1 AND $2) AS verified_refunds,
  (SELECT count(*) FROM receipts r JOIN pf_stripe_report_document d ON d.id=r.reference WHERE (d.settlement_at IS NULL OR d.settlement_at<now()-interval '2 days')) AS settlement_gaps,
  (SELECT count(*) FROM pf_crm_sync WHERE source='pf-report/settlement' AND error IS NOT NULL) AS settlement_errors,
  (SELECT count(*) FROM pf_crm_sync WHERE source LIKE 'pf-link/%' AND error IS NULL AND completed_at IS NOT NULL AND completed_at>now()-interval '1 day') AS link_coverage,
  (SELECT completed_at FROM pf_crm_sync WHERE source='pf-report/checkout' AND error IS NULL AND completed_at>now()-interval '1 day') AS checkout_coverage,
  (SELECT count(*) FROM pf_purchase p LEFT JOIN pf_report_purchases v USING(session_id) WHERE v.details_checked_at IS NULL AND EXISTS(SELECT 1 FROM pf_plan z WHERE z.stripe_price_id=p.price_id)) AS pending_reconciliation,
  (SELECT count(DISTINCT stripe_customer_id) FROM receipts) AS paying_accounts,
  (SELECT count(DISTINCT stripe_customer_id) FROM receipts WHERE (at AT TIME ZONE 'America/Los_Angeles')::date BETWEEN $1 AND $2) AS period_payers,
  (SELECT count(*) FROM pf_report_subscriptions WHERE status='active') AS subscriptions,
  (SELECT sum(pl.amount_cents) FROM pf_report_subscriptions s JOIN pf_plan pl ON s.price_id=pl.stripe_price_id WHERE s.status='active' AND pl.recurring) AS monthly_plan_value,
  (SELECT count(DISTINCT p.subscription_id) FROM pf_report_purchases p WHERE p.subscription_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM pf_crm_sync y WHERE y.source='pf-report-invoice/'||p.subscription_id AND y.completed_at>now()-interval '1 day' AND y.error IS NULL)) AS invoice_gaps,
  (SELECT count(*) FROM receipts WHERE refunded) AS flagged_refunds,
  (SELECT count(*) FROM pf_report_invoices WHERE status='open' AND remaining>0) AS open_invoices,
  (SELECT count(*) FROM pf_job WHERE status='COMPLETED' AND (coalesce(completed_at,updated_at) AT TIME ZONE 'America/Los_Angeles')::date BETWEEN $1 AND $2) AS completed,
  (SELECT count(*) FROM pf_stripe_event e WHERE ((event_type='invoice.payment_failed' AND EXISTS(SELECT 1 FROM pf_report_subscriptions s WHERE s.subscription_id=e.resource_id)) OR (event_type='checkout.session.async_payment_failed' AND EXISTS(SELECT 1 FROM pf_report_purchases p WHERE p.session_id=e.resource_id))) AND (created_at AT TIME ZONE 'America/Los_Angeles')::date BETWEEN $1 AND $2) AS failed_payment_events
  FROM entries`;
export async function finances(db,params,{summaryOnly=false}={}) {
  const range=period(params), args=[range.from,range.to];
  const {rows:[summary]}=await db.query(overviewSql,[...args,range.today]);
  if(summaryOnly)return {range,summary};
  const {rows:trend}=await db.query(financeLedger+`SELECT to_char(date_trunc('month',date),'YYYY-MM') AS month,
    coalesce(sum(cents) FILTER(WHERE basis='Receipt'),0) AS receipts_cents,
    coalesce(-sum(cents) FILTER(WHERE basis IN ('Paid','Verified fee')),0) AS paid_cost_cents,
    coalesce(-sum(cents) FILTER(WHERE basis='Estimate'),0) AS estimated_cost_cents
    FROM entries WHERE date BETWEEN $1 AND $2 GROUP BY 1 ORDER BY 1`,args);
  const page=Math.max(0,Math.min(100000,Number.parseInt(params.get('page'),10)||0));
  const {rows}=await db.query(financeLedger+`SELECT date::text,kind,provider,basis,cents,reference,entry_id,job_id,version
    FROM entries WHERE date BETWEEN $1 AND $2 ORDER BY date DESC,reference,entry_id LIMIT 51 OFFSET $3`,[...args,page*50]);
  return {range,summary,trend,rows};
}
export async function exportFinance(db,params) {
  const range=period(params);
  const {rows}=await db.query(financeLedger+`SELECT date::text,kind,provider,basis,cents,reference FROM entries
    WHERE date BETWEEN $1 AND $2 ORDER BY date,reference,entry_id LIMIT 20001`,[range.from,range.to]);
  if(rows.length>20000)throw new HttpError(400,'Choose a shorter date range for export.');
  const cell=v=>{let s=String(v??'');if(/^[\s]*[=+@\-\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';};
  const lines=[['Date (Pacific)','Type','Provider','Basis','USD','Reference'].join(',')];
  for(const r of rows)lines.push([cell(r.date),cell(r.kind),cell(r.provider),cell(r.basis),(Number(r.cents)/100).toFixed(2),cell(r.reference)].join(','));
  return new Response('\uFEFF'+lines.join('\r\n')+'\r\n',{headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="premiereflow-finances.csv"'}});
}
