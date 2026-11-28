import {randomUUID} from 'node:crypto';
import {providers,categories} from './admin-finance.mjs';
import {reviewStages,feedbackKinds} from './admin-hub.mjs';

export const escapeHtml=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const h=escapeHtml;
const usd=v=>v==null?'Unavailable':new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(Number(v)/100);
const card=(name,v)=>'<div class="metric"><strong>'+h(v??'Unavailable')+'</strong>'+h(name)+'</div>';
const cards=items=>'<div class="metrics">'+items.map(([name,v])=>card(name,v)).join('')+'</div>';
const options=(list,v)=>list.map(x=>'<option'+(x===v?' selected':'')+'>'+h(x)+'</option>').join('');
const input=(name,label,value='',type='text',attrs='')=>'<label>'+h(label)+' <input name="'+name+'" type="'+type+'" value="'+h(value)+'" '+attrs+'></label>';
const hidden=(name,v)=>input(name,'',v,'hidden');
const select=(name,label,values,v)=>'<label>'+h(label)+' <select name="'+name+'">'+options(values,v)+'</select></label>';
const memo=(name,label,v,max)=>'<label>'+h(label)+' <textarea name="'+name+'" maxlength="'+max+'">'+h(v)+'</textarea></label>';
const notice=s=>'<p class="notice">'+h(s)+'</p>';
export function dateFilter(section,range){
  return '<form method="get" class="filters">'+hidden('section',section)+input('from','From',range.from,'date','required')+
    input('to','Through',range.to,'date','required')+'<button>Apply dates</button></form>';
}
export function financialCards(s,home=false){
  const missingSource=!s.checkout_coverage || Number(s.link_coverage)!==4;
  const subscriptionCoverage=!(missingSource||Number(s.invoice_gaps));
  const gaps=missingSource||Number(s.incomplete_sales)||Number(s.pending_reconciliation)||Number(s.invoice_gaps);
  const reconciled=!gaps&&!Number(s.period_unresolved);
  const anyCost=Number(s.cost_entries)>0,hasPaid=Number(s.paid_entries)>0;
  const items=home?[
    ['Sales today · before tax and refunds',gaps?'Incomplete':usd(s.today_sales)],['Sales this month',gaps?'Incomplete':usd(s.month_sales)],
    ['Sales all time',gaps?'Incomplete':usd(s.lifetime_sales)],['Recorded spending today',usd(Number(s.today_cost_entries)?s.today_spent:null)],
    ['Recorded spending this month',usd(Number(s.month_cost_entries)?s.month_spent:null)]
  ]:[['Gross receipts · includes tax',missingSource?'Awaiting verification':usd(s.gross)],['Sales before tax and refunds',reconciled?usd(s.sales):'Incomplete'],
     ['Recorded paid expenses',usd(hasPaid?s.spent:null)],['Additional cost estimates',usd(anyCost?s.estimated_cost:null)],
     ['Verified Stripe processing fees',usd(missingSource||(Number(s.settlement_gaps)||Number(s.settlement_errors)||Number(s.invoice_gaps))?null:s.recorded_fees??0)],['Verified Stripe refunds',usd(missingSource||(Number(s.settlement_gaps)||Number(s.settlement_errors)||Number(s.invoice_gaps))?null:s.verified_refunds??0)]];
  items.push(['Recorded cash flow · receipts less paid expenses',usd(!missingSource&&!(Number(s.settlement_gaps)||Number(s.settlement_errors)||Number(s.invoice_gaps))&&hasPaid?Number(s.gross)-Number(s.spent)-Number(s.verified_refunds||0):null)],
    ['Estimated operating profit · recorded sales and costs',usd(reconciled&&anyCost&&!(Number(s.settlement_gaps)||Number(s.settlement_errors)||Number(s.invoice_gaps))&&!Number(s.verified_refunds)?Number(s.sales)-Number(s.spent)-Number(s.estimated_cost):null)],
    ['Monthly recurring revenue · plan-rate estimate',usd(!subscriptionCoverage?null:Number(s.subscriptions)?s.monthly_plan_value:0)],['Active subscriptions',subscriptionCoverage?s.subscriptions:'Awaiting verification'],
    ['Verified paying accounts · all time',subscriptionCoverage?s.paying_accounts:'Awaiting verification'],['Open subscription invoices',subscriptionCoverage?s.open_invoices:'Awaiting verification'],
    ['Verified payment failure events · selected period',subscriptionCoverage?s.failed_payment_events:'Awaiting verification']);
  items.push(['Sales per paying account',usd(reconciled&&Number(s.period_payers)?Number(s.sales)/Number(s.period_payers):null)],
    ['Direct cost / completed listing · period estimate',usd(Number(s.direct_entries)&&Number(s.completed)?Number(s.direct_cost)/Number(s.completed):null)],
    ['Gross margin / completed listing · period estimate',usd(reconciled&&Number(s.direct_entries)&&Number(s.completed)?(Number(s.sales)-Number(s.direct_cost))/Number(s.completed):null)]);
  return cards(items)+notice('USD · Pacific time. Sales are before tax and refunds. Cash flow subtracts verified refunds on their settlement date. Estimates are additional costs; change an estimate to Paid when its invoice arrives. Stripe fees and refunds come from settlement records linked to a verified PremiereFlow payment. Provider expenses entered by hand are labeled separately.');
}
export function expenseForm(row,today){
  return '<details><summary>'+h(row?'Edit expense':'Record an expense or estimate')+'</summary><form class="entry" method="post" action="/admin/expense">'+
    hidden('entry_id',row?.entry_id||randomUUID())+hidden('version',row?.version||0)+select('provider','Provider',providers,row?.provider)+
    select('category','Category',categories,row?.kind)+select('basis','Basis',['Paid','Estimate'],row?.basis)+
    input('date','Payment date or estimate date',row?.date||today,'date','required')+
    input('amount','USD',row?(Math.abs(Number(row.cents))/100).toFixed(2):'','number','min="0" step="0.01" required')+
    input('reference','Receipt reference or estimate basis',row?.reference,'text','maxlength="300" required')+
    input('job_id','Optional listing Job ID',row?.job_id)+'<button class="primary">Save expense</button></form></details>';
}
function trend(rows,table){
  if(!rows.length)return '';
  const high=Math.max(1,...rows.flatMap(x=>[Number(x.receipts_cents),Number(x.paid_cost_cents),Number(x.estimated_cost_cents)]));
  return '<h2>Monthly cash activity</h2><div class="trend">'+rows.map(x=>'<div><strong>'+h(x.month)+'</strong>'+
    [['Receipts',x.receipts_cents],['Paid costs',x.paid_cost_cents],['Estimates',x.estimated_cost_cents]].map(([name,v])=>
    '<label>'+name+' <meter value="'+Number(v)+'" max="'+high+'"></meter> '+usd(v)+'</label>').join('')+'</div>').join('')+'</div>';
}
export function financePage(d,params,table){
  const q=new URLSearchParams({from:d.range.from,to:d.range.to});
  let out=dateFilter('Finances',d.range)+financialCards(d.summary)+expenseForm(null,d.range.today)+trend(d.trend,table)+
    '<h2>Transactions and expenses</h2><a href="/admin/finance.csv?'+h(q)+'">Export selected dates as CSV</a>';
  out+=table(d.rows.slice(0,50).map(r=>({date:r.date,type:r.kind,provider:r.provider,basis:r.basis,usd:usd(r.cents),reference:r.reference})));
  out+=d.rows.slice(0,50).filter(x=>x.entry_id).map(r=>'<div>'+h(r.provider+' · '+r.reference)+expenseForm(r)+'</div>').join('');
  const current=Math.max(0,parseInt(params.get('page'),10)||0);q.set('section','Finances');
  function link(n,title){q.set('page',n);return '<a href="/admin?'+h(q)+'">'+title+'</a> ';}
  if(current)out+=link(current-1,'Previous');if(d.rows.length>50)out+=link(current+1,'Next');
  return out;
}
export function reviewPage(d,table){
  const today=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Los_Angeles'}).format(new Date());
  function form(row){const job=row?.job_id;
    return '<details><summary>'+h(row?'Edit feedback record':'Record feedback or request')+'</summary><form class="entry" method="post" action="/admin/feedback">'+
      hidden('entry_id',row?.entry_id||randomUUID())+hidden('version',row?.version||0)+
      (row?hidden('job_id',job):'<label>Completed customer job <select name="job_id">'+d.jobs.map(j=>'<option value="'+h(j.job_id)+'">'+h(j.vehicle_name+' · '+j.email)+'</option>').join('')+'</select></label>')+
      select('kind','Record type',feedbackKinds,row?.kind)+select('stage','Status',reviewStages,row?.stage)+input('date','Event date',row?.date||today,'date','required')+
      memo('feedback','Customer words or private notes',row?.feedback,6000)+memo('permission','Publication permission, scope and source',row?.permission_record,1600)+
      '<button>Save private record</button></form></details>';
  }
  return (d.jobs.length?form(null):notice('Feedback requests become available after a verified paying customer completes a listing.'))+
    (d.jobs.length?'<h2>Request customer feedback</h2>'+d.jobs.map(j=>{const subject='Your '+j.vehicle_name+' showroom images';
      const body='How did the showroom images for your '+j.vehicle_name+' work out? Was there anything you would change?\n\nNick\nPremiereFlow';
      return '<p>'+h(j.vehicle_name)+' · <a href="mailto:'+h(encodeURIComponent(j.email))+'?subject='+h(encodeURIComponent(subject))+'&amp;body='+h(encodeURIComponent(body))+'">Open email draft</a></p>';
    }).join('')+'<small>After sending from your mailbox, record the request above.</small>':'')+
    table(d.rows.map(r=>({vehicle:r.vehicle_name,type:r.kind,status:r.stage,feedback:r.feedback,permission:r.permission_record,date:r.date})))+
    d.rows.map(r=>'<div>'+h(r.vehicle_name)+form(r)+'</div>').join('');
}
export function contactForm(c){
  if(!c || c.note_version==null)return '';
  const follow=c.next_follow_up?new Intl.DateTimeFormat('en-CA',{timeZone:'America/Los_Angeles'}).format(new Date(c.next_follow_up)):'';
  return '<form class="entry" method="post" action="/admin/contact">'+hidden('email',c.email)+hidden('version',c.note_version)+
    memo('notes','Private notes',c.notes,4000)+input('follow_up','Manual follow-up date',follow,'date')+
    '<label><input type="checkbox" name="demo" value="yes"'+(c.demo_requested?' checked':'')+'> Demo requested</label><button>Save contact</button></form>';
}
export function retentionPage(d,table){
  return dateFilter('Retention',d.range)+cards([['First-time payers',d.summary.new_payers],['Returning payers',d.summary.returning_payers],
    ['Pre-tax sales from repeat purchases',usd(d.summary.repeat_sales_cents)],['Inactive paying accounts · 30 days',d.summary.inactive_payers_30d],['Accounts with a cancellation · selected period',d.summary.accounts_with_cancellation],['Canceled subscriptions on record',d.summary.currently_canceled]])+
    '<h2>Signup cohorts</h2>'+table(d.signup)+'<h2>First-purchase cohorts</h2>'+table(d.cohorts)+'<h2>Customer activity</h2>'+table(d.rows);
}
export {cards};
