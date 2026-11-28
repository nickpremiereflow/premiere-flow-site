import {apifyClient,APIFY_USER,DISCOVERY_ACTOR,CREDIT_REVIEW} from '../server/dealer-apify.mjs';
if(process.env.CONTEXT==='production') {
 try {
  const api=apifyClient(process.env.PF_APIFY_TOKEN);
  const run=await api('/actor-runs/'+CREDIT_REVIEW.referenceRun);
  if(run.userId!==APIFY_USER||run.actId!==DISCOVERY_ACTOR||run.id!==CREDIT_REVIEW.referenceRun)throw new Error('Apify ownership mismatch');
  console.log('APIFY SCOPED READ CONNECTION VERIFIED; dispatch remains subject to the unchanged credit gate.');
 } catch(error) {console.error('Apify connection stopped: '+error.message);process.exitCode=1;}
}
