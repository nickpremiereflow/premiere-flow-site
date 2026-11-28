import {productionEnv,origin} from './host-boundary.mjs';
export const adminPreviewOrigin='https://spectacular-paletas-1807b2.netlify.app';
export function adminContext(request,env,context){
 const actual=new URL(request.url).origin;
 // An unpublished, immutable deploy URL may serve the same owner-only admin.
 // Derive the hostname from provider deployment identity, never request headers.
 // Customer/payment routes remain closed by host-boundary on this deployment.
 const deployId=context?.deploy?.id;
 const isolatedOrigin=typeof deployId==='string'&&/^[a-f0-9]{24}$/.test(deployId)
  ?`https://${deployId}--spectacular-paletas-1807b2.netlify.app`:null;
 if(isolatedOrigin&&actual===isolatedOrigin
  &&context.site?.id==='6713e63f-8767-4448-85bc-e6f10519ad8c'
  &&context.deploy.context==='production'&&context.deploy.published===false
  &&env.PF_ADMIN_ENABLED==='true'&&env.PF_SITE_URL===origin
  &&env.PF_DATA_AUTHORITY==='neon'&&env.PF_STORAGE_PROVIDER==='r2'
  &&!env.PF_PREVIEW_SERVICE_ACCESS&&env.PF_ENGINE_MODE!=='neon_preview')
  return {env:{...env,VERCEL_ENV:'production'},origin:isolatedOrigin};
 const production=productionEnv(env,context);
 if(actual===origin&&production)return {env:production,origin};
 if(actual!==adminPreviewOrigin||context?.site?.id!=='6713e63f-8767-4448-85bc-e6f10519ad8c'||context.deploy?.context!=='production'||context.deploy.published!==true||env.PF_SITE_URL!==origin||env.PF_DATA_AUTHORITY!=='neon'||env.PF_STORAGE_PROVIDER!=='r2'||env.PF_PREVIEW_SERVICE_ACCESS||env.PF_ENGINE_MODE==='neon_preview')return null;
 // Only this admin function uses the alternate hostname. Customer/payment routes remain canonical-only.
 return {env:{...env,VERCEL_ENV:'production'},origin:adminPreviewOrigin};
}
