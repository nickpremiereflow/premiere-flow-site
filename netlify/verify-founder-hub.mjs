import assert from 'node:assert/strict';
import {getDatabase} from '../server/database.mjs';
import {createAdmin} from '../server/admin.mjs';
import {crmData} from '../server/admin-data.mjs';
import {adminPage} from '../server/admin-page.mjs';
import {stripeStreams,reportingClient} from '../server/admin-stripe-ledger.mjs';
import {origin} from './host-boundary.mjs';

// Read model verification runs only inside the build. No session, customer, or expense is created.
if(process.env.CONTEXT==='production'){
  const db=getDatabase('founder-release');
  let step='runtime permissions';
  try{
    const {rows:[access]}=await db.query(`SELECT current_user AS runtime,
      has_table_privilege(current_user,'pf_founder_expense','INSERT') AS expenses,
      has_table_privilege(current_user,'pf_founder_feedback','INSERT') AS feedback,
      has_column_privilege(current_user,'pf_crm_payment','details_checked_at','UPDATE') AS reconciliation,
      has_table_privilege(current_user,'pf_founder_expense','DELETE') AS destructive,
      has_table_privilege(current_user,'pf_legacy_record','SELECT') AS historical_access`);
    assert.equal(access.runtime,'pf_netlify_runtime');
    assert.ok(access.expenses&&access.feedback&&access.reconciliation&&!access.destructive&&!access.historical_access);
    step='provider binding';
    assert.ok((await stripeStreams(db,process.env)).some(s=>s.name==='pf-report/checkout'));
    if(process.env.PF_STRIPE_REPORTING_KEY){
      step='dedicated live reporting merchant';
      const stripe=await reportingClient(process.env)();
      const {offers}=await import('../server/offers.mjs');
      for(const offer of Object.values(offers).filter(offer=>offer.linkId)){
        const page=await stripe.checkout.sessions.list({payment_link:offer.linkId,status:'complete',limit:1});
        assert.ok(Array.isArray(page.data));
        for(const session of page.data)assert.ok(session.livemode&&session.payment_link===offer.linkId);
      }
      console.log('Independent admin reporting credential matched the Premiere Flow live merchant.');
    } else {
      console.log('Admin Stripe reporting is gated pending its dedicated read-only key.');
    }
    const pages=['Overview','Outreach','Contacts','Customers','Finances','Retention','Reviews','Operations','Settings'];
    const admin=createAdmin({db,env:process.env});
    for(const page of pages){
      step=page;
      const q=new URLSearchParams({section:page});
      assert.equal((await admin(new Request(origin+'/admin/api?'+q))).status,401);
      const data=await crmData(db,page,q);
      assert.ok(adminPage(page,data,q).includes('<h1>'+page+'</h1>'));
    }
    for(const path of ['finance.csv','asset?id=unknown']){
      assert.equal((await admin(new Request(origin+'/admin/'+path))).status,401);
    }
    const {rows:[counts]}=await db.query('SELECT count(*)::int contacts, count(inventory_vehicle)::int vehicles,count(draft_subject)::int drafts,count(*) FILTER (WHERE campaign_id IS NOT NULL)::int enrolled FROM pf_crm_contact');
    assert.ok(counts.vehicles>=25&&counts.drafts>=25);assert.ok(counts.enrolled>=10);
    console.log('Founder dashboard verified: all nine private sections rendered with the Production app role, anonymous access denied. Linked vehicle records: '+counts.vehicles+'. Campaign recipients: '+counts.enrolled+'.');
  }catch{console.error('Founder dashboard check stopped at '+step+'.');process.exitCode=1;}
  finally{await db.end();}
}
