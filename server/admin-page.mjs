import {crmCss,contactList,contactDetail,messages,filterPills} from './admin-crm-view.mjs';
import {cards,contactForm,financialCards,financePage,retentionPage,reviewPage,escapeHtml} from './admin-business-view.mjs';
import {knownMailboxes} from './admin-mail.mjs';
const sections=['Overview','Outreach','Contacts','Customers','Finances','Retention','Reviews','Operations','Settings'];
const html=escapeHtml;
const label=k=>({verified_checkout_usd:'Verified checkout receipts · USD',received_messages:'Incoming business messages',interested_contacts:'Positive interest',
  email:'Email',hold_reason:'Hold reason',customer_records:'Customer accounts',paid_checkouts:'Paid checkouts',active_customers:'Active accounts'}[k]||k.replaceAll('_',' '));
const value=v=>v instanceof Date?v.toLocaleString('en-US',{timeZone:'America/Los_Angeles'}):v??'—';
const css='*{box-sizing:border-box}body{margin:0;color:#f2f0ea;background:#101111;font:16px/1.45 system-ui}main{max-width:1500px;margin:auto;padding:24px}header,nav,form,.metrics{display:flex;gap:12px;align-items:center;flex-wrap:wrap}header{justify-content:space-between}h1{font-size:clamp(1.8rem,4vw,3rem);margin:.8em 0 .45em}h2{font-size:1.15rem;margin-top:2em}nav{border-bottom:1px solid #45433d;padding:12px 0}a{color:#e3c384}nav a{padding:.35em;text-decoration:none}nav a[aria-current]{border-bottom:2px solid #e3c384;color:white}button,input,select,textarea{font:inherit;border:1px solid #625d50;border-radius:6px;padding:.55em .75em;background:#242625;color:white}button{cursor:pointer}button.primary{background:#e3c384;color:#171512}input{max-width:100%}button:focus-visible,a:focus-visible{outline:3px solid white}small,th,.muted{color:#c2c0ba}.metrics{align-items:stretch}.metric{background:#202120;padding:14px 20px;border-radius:6px;min-width:150px}.metric strong{display:block;font-size:1.65em}.scroll{overflow:auto}table{border-collapse:collapse;width:100%;margin-top:1.2rem}th,td{text-align:left;vertical-align:top;padding:10px;border-bottom:1px solid #353633}th{text-transform:capitalize;white-space:nowrap}td{min-width:90px}details{max-width:42em;min-width:10em}pre{white-space:pre-wrap;font:inherit}form.filters{margin:1.2rem 0}.notice{padding:.8em;border-left:3px solid #d8b679;background:#212220}';
const hubCss='body{background:#101111}main{max-width:1320px;padding:clamp(16px,3vw,44px)}header{border-top:3px solid #bc9a62;padding:20px 0 10px}header strong{font-size:1.25rem}.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px}.metric{font-size:.86rem;min-width:0;background:#1b1d1d;border:1px solid #343531;border-radius:10px}.metric strong{font-weight:600;font-variant-numeric:tabular-nums;margin-bottom:5px}.entry{background:#1c1e1e;padding:18px;margin:12px 0;align-items:flex-end}.entry label,.trend label{display:grid;gap:4px}.entry textarea{min-width:min(340px,75vw)}summary{cursor:pointer;color:#e3c384}nav{gap:4px}nav a{padding:8px 12px}.trend{display:flex;gap:20px;flex-wrap:wrap}.trend label{display:flex;align-items:center}meter{accent-color:#caa564}th{font-size:.8rem}td{font-size:.94rem}button:hover{border-color:#bc9a62}@media(max-width:680px){header form input{width:150px}nav{flex-wrap:nowrap;overflow-x:auto}nav a{white-space:nowrap}.metrics{grid-template-columns:repeat(2,minmax(0,1fr))}.metric{padding:10px}.entry label{max-width:100%}.scroll{max-width:calc(100vw - 32px)}}';
function layout(title,body){
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>'+html(title)+' · PremiereFlow</title><style>'+css+hubCss+crmCss+'</style></head><body><a href="/admin/review">Image review queue</a><main>'+body+'</main></body></html>';
}
export const loginPage=()=>layout('Admin sign-in','<h1>PremiereFlow admin</h1><form action="/admin/sign-in" method="post"><button class="primary">Sign in with Google</button></form>');
function table(rows){
  if(!rows?.length)return '<p class="muted">No matching records.</p>';
  const columns=Object.keys(rows[0]);
  return '<div class="scroll"><table><thead><tr>'+columns.map(c=>'<th>'+html(label(c))+'</th>').join('')+'</tr></thead><tbody>'+
    rows.map(row=>'<tr>'+columns.map(c=>{
      const v=html(value(row[c]));
      if(c==='body'||c==='draft_body')return '<td><details><summary>Read message</summary><pre>'+v+'</pre></details></td>';
      if(['preview_url','listing_url'].includes(c)&&/^https:\/\//i.test(row[c]||''))return '<td><a href="'+v+'" rel="noopener noreferrer" target="_blank">'+(c==='preview_url'?'Open preview':'Open listing')+'</a></td>';
      if(c==='asset_id')return '<td><a href="/admin/asset?id='+encodeURIComponent(row[c])+'">View</a> · <a href="/admin/asset?download=1&amp;id='+encodeURIComponent(row[c])+'">Download</a></td>';
      if(c==='email')return '<td><a href="/admin?section=History&amp;email='+encodeURIComponent(row[c])+'">'+v+'</a></td>';
      return '<td>'+v+'</td>';
    }).join('')+'</tr>').join('')+'</tbody></table></div>';
}
export function adminPage(section,data,params,refresh){
  const nav=sections.map(s=>'<a '+(section===s?'aria-current="page" ':'')+'href="/admin?section='+encodeURIComponent(s)+'">'+html(s)+'</a>').join('');
  let content='<header><a href="/admin" aria-label="PremiereFlow overview"><img src="/logo.png" alt="PremiereFlow" style="width:180px;max-width:45vw;height:auto"></a><form action="/admin"><input type="hidden" name="section" value="Contacts"><input aria-label="Search dealers, contacts and vehicles" name="q" type="search" placeholder="Find a dealer or vehicle"><button>Search</button></form><form method="post" action="/admin/logout"><button>Sign out</button></form></header><nav>'+nav+'</nav><h1>'+html(section)+'</h1>';
  if(refresh)content+='<div class="notice" role="status">'+(refresh.busy?'Another refresh is running.':refresh.sources.map(s=>html(s.source)+' · '+html(s.error||s.read+' read'+(s.complete?'':' · more to sync'))).join('<br>'))+'</div>';
  const checked=new Date().toLocaleString('en-US',{timeZone:'America/Los_Angeles',timeZoneName:'short'});
  content+='<small>Database read '+html(checked)+'</small>';
  if(section==='Finances')content+=financePage(data,params,table);
  else if(section==='Retention')content+=retentionPage(data,table);
  else if(section==='Reviews')content+=reviewPage(data,table);
  else if(section==='History'){content+=contactDetail(data);if(data.payments?.length)content+='<h2>Purchases</h2>'+table(data.payments);if(data.jobs?.length)content+='<h2>Listing jobs</h2>'+table(data.jobs);if(data.assets?.length)content+='<h2>Assets</h2>'+table(data.assets);if(data.support?.length)content+='<h2>Support</h2>'+table(data.support);}
  else if(section==='Operations')content+=cards(Object.entries(data.totals).map(([k,v])=>[label(k),v]))+'<h2>Recent listing jobs</h2>'+table(data.jobs);
  else if(section==='Overview'||section==='Settings'){
    content+='<form method="post" action="/admin/refresh"><button class="primary">Refresh connections</button></form>';
    if(!data.sources.length||data.sources.some(s=>s.error||!s.completed_at))content+='<p class="notice">Coverage is incomplete. Activity below reflects imported records.</p>';
    if(section==='Overview'){
      const completed=data.sources.filter(s=>s.completed_at).map(s=>new Date(s.completed_at).getTime());
      if(completed.length)content+='<p class="muted">Latest completed source sync '+html(value(new Date(Math.max(...completed))))+' Pacific · <a href="/admin?section=Settings">Times by source</a></p>';
      content+='<h2>Money</h2>'+financialCards(data.finance,true)+'<h2>Sales activity</h2>'+
        cards([['Verified prospect emails',data.metrics.verified_prospects],['Tracked prospects',data.metrics.prospects],['Emails sent today',data.metrics.sent_today],['Non-automated replies',data.metrics.received_messages],
          ['Interested contacts',data.metrics.interested_contacts],['Demo requests',data.metrics.demo_requests],['Follow-ups due',data.metrics.follow_ups_due],
          ['Prospects converted',data.metrics.converted_prospects],['Tracked prospect conversion',Number(data.metrics.tracked_prospects)?(100*Number(data.metrics.converted_prospects)/Number(data.metrics.tracked_prospects)).toFixed(1)+'%':'Unavailable']])+
        '<h2>Operations</h2>'+cards(Object.entries(data.ops).map(([k,v])=>[label(k),v]))+'<h2>Needs attention</h2>'+table(data.followups)+
        '<h2>Messaging comparison</h2>'+table(data.cohorts)+'<p><a href="/admin?section=Inbox">Read business conversations</a> · <a href="/admin?section=Settings">Connection health</a></p>';
    }else{
    content+='<h2>Verified Gmail accounts and aliases</h2>'+
      (data.mailboxes?.length?table(data.mailboxes):'<p class="muted">No business Gmail account has been verified.</p>');
    const aliases=new Set((data.mailboxes||[]).flatMap(box=>box.aliases));
    const primaries=new Set((data.mailboxes||[]).map(box=>box.mailbox));
    const choices=knownMailboxes.filter(box=>!aliases.has(box)||primaries.has(box));
    if(choices.length)content+='<form action="/admin/connect-mailbox" method="post"><label>Business Gmail account <select name="mailbox">'+
      choices.map(box=>'<option>'+html(box)+'</option>').join('')+'</select></label><button>Connect read-only access</button></form>';
    content+='<h2>Connection history</h2>'+table(data.sources);
    }
  }else{
    if(section==='Contacts')content+='<p><a href="/admin?section=Research">Open dealer research</a></p>';
    if(section==='Research')content+='<p>Research records require current inventory evidence, fresh contact verification and suppression review before enrollment.</p><h2>Research queue</h2>'+table(data.jobs);
    if(section==='History'&&data.contact)content+=table([data.contact])+contactForm(data.contact)+'<h2>Purchases</h2>'+table(data.payments)+
      '<h2>Listing jobs</h2>'+table(data.jobs)+'<h2>Generated assets</h2>'+table(data.assets)+'<h2>Support</h2>'+table(data.support)+'<h2>Conversation history</h2>';
    else if(section!=='History'){
      const field=(n,title,type='text')=>'<label>'+title+' <input type="'+type+'" name="'+n+'" value="'+html(params.get(n)||'')+'"></label>';
      content+='<form class="filters" action="/admin"><input type="hidden" name="section" value="'+html(section)+'">'+field('q','Search');
      if(section==='Inbox')content+=field('mailbox','Mailbox')+field('date','Date','date');
      if(section==='Outreach'||section==='Contacts')content+='<label>Tier <select name="tier"><option value="">All</option>'+['A','B','C'].map(t=>'<option '+(params.get('tier')===t?'selected':'')+'>'+t+'</option>').join('')+'</select></label>';
      if(!['Customers','Customers & Payments','Research'].includes(section))content+='<label>Status <select name="status"><option value="">All</option>'+['New','Held','Drafted','Scheduled','Sent','Replied','Follow-up needed','Interested','Not interested','Converted','Suppressed'].map(s=>'<option '+(params.get('status')===s?'selected':'')+'>'+s+'</option>').join('')+'</select></label>';
      content+='<button>Filter</button></form>';
    }
    let rows=data.rows.slice(0,50);
    if(section==='Contacts'||section==='Outreach')rows=rows.map(r=>({company:r.company,email:r.email,tier:r.tier,inventory_vehicle:r.inventory_vehicle,status:r.status,last_contact:r.last_contact,next_follow_up:r.next_follow_up}));
    content+=['Contacts','Outreach'].includes(section)?filterPills(section,params)+contactList(data.rows.slice(0,50)):section==='Inbox'?messages(rows,{inbox:true}):table(rows);
    const page=Math.max(0,parseInt(params.get('page')||'0',10)||0);
    const paging=(n,name)=>{const next=new URLSearchParams(params);next.set('page',n);return '<a href="/admin?'+html(next.toString())+'">'+name+'</a> ';};
    if(page>0)content+=paging(page-1,'Previous');
    if(data.rows.length>50)content+=paging(page+1,'Next');
  }
  return layout(section,content);
}
export const validSection=s=>sections.includes(s)||['Inbox','History','Customers & Payments','Research'].includes(s);
