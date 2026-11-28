import {reviewPage,reviewImage,reviewDecision} from './admin-review.mjs';
import {qualityChecks} from './quality-release.mjs';
import {mediaService} from './media-service.mjs';
import {r2Store} from './r2-store.mjs';
import {validateImageUrl} from './portal.mjs';
import {exportFinance} from './admin-finance.mjs';
import {saveFounderRecord} from './admin-hub.mjs';
import {getDatabase} from './database.mjs';
import {adminLogin} from './admin-login.mjs';
import {mailboxAccess} from './admin-mailbox-access.mjs';
import {crmData} from './admin-data.mjs';
import {reconcile} from './admin-sync.mjs';
import {adminPage,loginPage,validSection} from './admin-page.mjs';
import {requireSameOrigin,HttpError} from './http.mjs';

const appOrigin='https://www.premiereflow.com';
function protectedResponse(response){
  response.headers.set('Cache-Control','private, no-store, max-age=0');
  response.headers.set('X-Robots-Tag','noindex, nofollow, noarchive');
  response.headers.set('X-Content-Type-Options','nosniff');
  response.headers.set('Referrer-Policy','same-origin');
  response.headers.set('X-Frame-Options','DENY');
  response.headers.set('Content-Security-Policy',"default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action 'self' https://accounts.google.com; base-uri 'none'; frame-ancestors 'none'");
  return response;
}
const page=(body,status=200)=>new Response(body,{status,headers:{'content-type':'text/html; charset=utf-8'}});
export function createAdmin({db,env,origin=appOrigin,login=adminLogin(db,env,origin),read=crmData,sync=reconcile,reviewOnly=false,acceptanceAccount}){
  async function route(req){
    const url=new URL(req.url);
    if(url.origin!==origin)return new Response('Not found.',{status:404});
    const path=url.pathname.replace(/\/$/,'');
    if(reviewOnly&&!['/admin','/admin/sign-in','/admin/callback','/admin/logout','/admin/review','/admin/review-image'].includes(path))return new Response('Not found.',{status:404});
    if(!['/admin','/admin/api','/admin/refresh','/admin/sign-in','/admin/callback','/admin/logout','/admin/connect-mailbox','/admin/mailbox-callback','/admin/expense','/admin/contact','/admin/feedback','/admin/finance.csv','/admin/asset','/admin/review','/admin/review-image'].includes(path))return new Response('Not found.',{status:404});
    if(req.method==='POST')requireSameOrigin(req,origin);
    if(path==='/admin/sign-in'&&req.method==='POST')return login.start();
    if(path==='/admin/callback'&&req.method==='GET')return login.finish(req);
    if(!await login.authenticated(req))return path==='/admin'&&req.method==='GET'?page(loginPage(),401):new Response('Admin sign-in required.',{status:401});
    if(reviewOnly&&path==='/admin'&&req.method==='GET')return new Response(null,{status:303,headers:{Location:new URL('/admin/review',origin).href,'Cache-Control':'no-store'}});
    if(path==='/admin/review'&&req.method==='GET')return page(await reviewPage(db,url.searchParams,acceptanceAccount));
    if(path==='/admin/review-image'&&req.method==='GET')return reviewImage(db,r2Store(env),url.searchParams,acceptanceAccount);
    if(path==='/admin/review'&&req.method==='POST'){
      const form=await req.formData(),input=Object.fromEntries(form);
      input.attempt=Number(input.attempt);input.ordinal=Number(input.ordinal);
      input.checks=Object.fromEntries(qualityChecks.map(k=>[k,form.get(k)]));
      await reviewDecision(db,input,acceptanceAccount);
      return new Response(null,{status:303,headers:{location:'/admin/review'}});
    }
    if(path==='/admin/connect-mailbox'&&req.method==='POST')return mailboxAccess(db,env,origin).start(req);
    if(path==='/admin/mailbox-callback'&&req.method==='GET')return mailboxAccess(db,env,origin).finish(req);
    if(req.method==='POST'&&path==='/admin/logout')return login.logout(req);
    if(path==='/admin/asset'&&req.method==='GET'){
      const {rows:[asset]}=await db.query(`SELECT a.url,a.provider,c.user_id,c.account_id FROM pf_asset a JOIN pf_job j USING(job_id)
        JOIN pf_customer c USING(account_id) WHERE a.asset_id=$1 AND a.kind='generated' AND j.status='COMPLETED' AND a.attempt=j.attempt_count`,
        [(url.searchParams.get('id')||'').slice(0,350)]);
      if(!asset)throw new HttpError(404,'No completed asset was found.');
      let target;
      const download=url.searchParams.get('download')==='1';
      if(asset.provider==='r2'){
        const media=mediaService(db,r2Store(env),origin);
        target=(await media.assetAccess({accountId:asset.account_id,userId:asset.user_id},asset.url,{attachment:download})).url;
      }else if(asset.provider==='uploadcare'){
        target=validateImageUrl(asset.url);
        if(download){const downloadUrl=new URL(target);downloadUrl.searchParams.set('dl','1');target=downloadUrl.toString();}
      }else throw new HttpError(404,'This storage provider is unavailable.');
      return new Response(null,{status:302,headers:{location:target}});
    }
    if(path==='/admin/finance.csv'&&req.method==='GET')return exportFinance(db,url.searchParams);
    if(req.method==='POST'&&['/admin/expense','/admin/contact','/admin/feedback'].includes(path)){
      const destination=await saveFounderRecord(db,req,path.slice('/admin/'.length));
      return new Response(null,{status:303,headers:{location:destination}});
    }
    let refresh;
    if(path==='/admin/refresh'&&req.method==='POST')refresh=await sync(db,env);
    else if(req.method!=='GET'||!['/admin','/admin/api'].includes(path))return new Response('Method not allowed.',{status:405});
    const section=url.searchParams.get('section')||'Overview';
    if(!validSection(section))return new Response('Section not found.',{status:404});
    const data=await read(db,section,url.searchParams);
    return path==='/admin/api'?Response.json(data):page(adminPage(section,data,url.searchParams,refresh));
  }
  return async req=>{
    try{return protectedResponse(await route(req));}
    catch(e){return protectedResponse(new Response(e instanceof HttpError?e.message:'Admin request could not be completed.',{status:e instanceof HttpError?e.status:503}));}
  };
}
export function liveAdmin(request,env=process.env,origin=appOrigin){
  if(env.PF_ADMIN_ENABLED!=='true'||env.PF_SITE_URL!==appOrigin||env.PF_DATA_AUTHORITY!=='neon'||!env.DATABASE_URL||
    !env.PF_ADMIN_GOOGLE_CLIENT_ID||!env.PF_ADMIN_GOOGLE_CLIENT_SECRET||new URL(request.url).origin!==origin){
    return protectedResponse(new Response('Admin is unavailable.',{status:503}));
  }
  return createAdmin({db:getDatabase('admin'),env,origin})(request);
}
