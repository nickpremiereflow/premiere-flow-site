import {getDatabase} from '../server/database.mjs';
import {Pool} from 'pg';
// Fail before publishing if the release's database safeguards are absent.
if(process.env.CONTEXT==='production'){
 const acceptance=process.env.PF_ACCEPTANCE_ENABLED==='true';
 if(acceptance&&!process.env.PF_ACCEPTANCE_DATABASE_URL)throw Error('Acceptance database missing');
 const db=acceptance?new Pool({connectionString:process.env.PF_ACCEPTANCE_DATABASE_URL,max:1,connectionTimeoutMillis:8000}):getDatabase();
 try{
  const {rows:[r]}=await db.query(`SELECT
   has_table_privilege('pf_image_review','SELECT,INSERT,UPDATE')
   AND has_function_privilege('pf_review_complete(uuid,integer)','EXECUTE')
   AND position('BETWEEN 3 AND 10' in pg_get_functiondef('pf_review_complete(uuid,integer)'::regprocedure))>0
   AND position('source_count NOT BETWEEN 3 AND 10' in pg_get_functiondef('pf_enqueue_engine(text,text,uuid,text,jsonb)'::regprocedure))>0
   AND EXISTS(SELECT 1 FROM pg_trigger WHERE tgname='pf_completion_review' AND tgenabled='O')
   AND EXISTS(SELECT 1 FROM pf_plan WHERE plan_id='single_v2' AND amount_cents=3900 AND active)
   AND EXISTS(SELECT 1 FROM pf_plan WHERE plan_id='partner_v2' AND amount_cents=29900 AND active)
   AND EXISTS(SELECT 1 FROM pf_plan WHERE plan_id='unlimited_v2' AND amount_cents=49900 AND active) AS ready`);
  if(!r?.ready)throw new Error('Review schema or prices not ready');
  console.log('Human review schema, release trigger and commercial prices verified.');
 }catch{console.error('Human review release prerequisites are not ready; refusing deployment.');process.exitCode=1;}
 finally{await db.end();}
}
