import {liveAdmin} from '../../server/admin.mjs';
import {adminContext} from '../admin-boundary.mjs';
import {acceptanceAdmin} from '../acceptance-admin.mjs';
import {safeError} from '../../server/http.mjs';
export const config={path:['/admin','/admin/*']};
export default async function(request,context){
 try{
  // A designated acceptance host must never fall through to Production reporting,
  // even when its acceptance config is incomplete/disabled.
  if(context?.deploy?.published===false)return await acceptanceAdmin(request,context,process.env);
  const selected=adminContext(request,process.env,context);
  return selected?liveAdmin(request,selected.env,selected.origin):new Response('Admin is unavailable.',{status:503,headers:{'Cache-Control':'no-store'}});
 }catch(error){return safeError(error);}
}
