import {getDatabase} from '../../server/database.mjs';
import {researchTick} from '../../server/dealer-apify.mjs';
import {canSyncBusiness} from '../host-boundary.mjs';
export const config={schedule:'*/5 * * * *'};
export default async function(_request,context) {
  if(!canSyncBusiness(process.env,context) || !process.env.PF_APIFY_TOKEN) return;
  // The database limits launch to one reviewed run total from approved November credits.
  // Invocations also reconcile existing runs; they never enroll or message a dealer.
  try {
    const receipt=await researchTick(getDatabase('dealer-discovery'),process.env,{launch:true});
    console.log('DEALER DISCOVERY '+JSON.stringify(receipt));
  } catch(error) {console.error('DEALER DISCOVERY STOPPED '+error.message);}
}
