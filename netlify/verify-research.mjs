import assert from 'node:assert/strict';
import {getDatabase} from '../server/database.mjs';
import {crmData} from '../server/admin-data.mjs';
import {adminPage} from '../server/admin-page.mjs';
import {createAdmin} from '../server/admin.mjs';
import {origin} from './host-boundary.mjs';
if(process.env.CONTEXT==='production') {
 const db=getDatabase('research-release');
 try {
  const {rows:[counts]}=await db.query(`SELECT current_user runtime,
   has_table_privilege(current_user,'pf_research_business','INSERT') research,
   has_table_privilege(current_user,'pf_research_business','DELETE') destructive,
   (SELECT count(*) FROM pf_research_business) businesses,
   (SELECT count(*) FROM pf_crm_contact) contacts,
   (SELECT count(*) FROM pf_crm_contact WHERE campaign_id IS NOT NULL) enrolled,
   (SELECT count(*) FROM pf_crm_contact WHERE tier='A') tier_a`);
  assert.equal(counts.runtime,'pf_netlify_runtime');assert.ok(counts.research&&!counts.destructive);
  assert.ok(Number(counts.contacts)>=25);assert.ok(Number(counts.enrolled)>=10);assert.equal(Number(counts.tier_a),8);
  const params=new URLSearchParams({section:'Research'});
  assert.equal((await createAdmin({db,env:process.env})(new Request(origin+'/admin/api?'+params))).status,401);
  const data=await crmData(db,'Research',params);assert.ok(adminPage('Research',data,params).includes('<h1>Research</h1>'));
  console.log('Research read-only release check passed '+JSON.stringify(counts));
 } catch {console.error('Research release check failed');process.exitCode=1;} finally {await db.end();}
}
