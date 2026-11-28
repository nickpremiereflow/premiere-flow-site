import {acceptanceContext} from './acceptance-boundary.mjs';
import {getAcceptanceResources} from '../server/acceptance-runtime.mjs';
import {createAdmin} from '../server/admin.mjs';
export async function acceptanceAdmin(request,context,env,{resources=getAcceptanceResources,admin=createAdmin}={}){
 const selected=acceptanceContext(request,env,context,{onReject:reason=>console.warn('Acceptance configuration rejected: '+reason)});
 if(!selected||env.PF_ADMIN_ENABLED!=='true'||!env.PF_ADMIN_GOOGLE_CLIENT_ID||!env.PF_ADMIN_GOOGLE_CLIENT_SECRET)return new Response('Acceptance admin is unavailable.',{status:503,headers:{'Cache-Control':'no-store'}});
 const isolated=await resources(selected.env);
 // Google owner authorization is unchanged. Admin session/review rows are isolated,
 // and no reporting, outreach, mailbox-connect or expense routes are exposed here.
 const adminEnv={...selected.env,PF_ADMIN_ENABLED:'true',PF_ADMIN_GOOGLE_CLIENT_ID:env.PF_ADMIN_GOOGLE_CLIENT_ID,PF_ADMIN_GOOGLE_CLIENT_SECRET:env.PF_ADMIN_GOOGLE_CLIENT_SECRET};
 return admin({db:isolated.databaseFor('admin'),env:adminEnv,origin:selected.origin,reviewOnly:true,acceptanceAccount:selected.env.PF_ENGINE_ACCEPTANCE_ACCOUNT})(request);
}
