import {getPortal} from '../../server/runtime.mjs';
import {getAcceptancePortal} from '../../server/acceptance-runtime.mjs';
import {safeError} from '../../server/http.mjs';
import {forward} from '../host-boundary.mjs';
import {forwardAcceptance} from '../acceptance-boundary.mjs';
export const config={path:'/api/*'};
export default async(request,context)=>{
 try{
  // This branch cannot change published customer routing or use production getPortal.
  if(context?.deploy?.published===false)return await forwardAcceptance(request,context,process.env,getAcceptancePortal);
  return await forward(request,context,process.env,getPortal);
 }catch(error){return safeError(error);}
};
