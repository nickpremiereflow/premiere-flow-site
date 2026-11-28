import {Pool} from 'pg';
import {buildPortal} from './runtime.mjs';
// Separate channel pools and portal cache: never call process.env-based getDatabase.
const instances=new Map();
export async function getAcceptanceResources(env){
 if(env.PF_ENGINE_MODE!=='neon_netlify_acceptance'||env.VERCEL_ENV!=='preview'||env.PF_STRIPE_MODE!=='test')throw new Error('Acceptance runtime required');
 const key=env.DATABASE_URL+'\0'+env.PF_SITE_URL;
 if(!instances.has(key)){
  const creating=(async()=>{
   const pools=new Map();
   const databaseFor=(channel='application')=>{if(!pools.has(channel)){
    const p=new Pool({connectionString:env.DATABASE_URL,max:3,connectionTimeoutMillis:8000,idleTimeoutMillis:10000});p.on('error',()=>console.error('Acceptance database connection failed'));pools.set(channel,p);
   }return pools.get(channel);};
   try{
    const {rows:[r]}=await databaseFor().query(`SELECT
      count(*) FILTER (WHERE c.account_id=$1 AND u.email=$2)::int AS expected
      FROM pf_customer c JOIN pf_user u ON u.id=c.user_id`,[env.PF_ENGINE_ACCEPTANCE_ACCOUNT,env.PF_ACCEPTANCE_EMAIL]);
    if(r.expected!==1)throw new Error('Acceptance database must contain the approved test customer and email');
    let portal;
    return {databaseFor,getPortal(){if(!portal)portal=buildPortal(env,databaseFor);return portal;}};
   }catch(e){await Promise.all([...pools.values()].map(p=>p.end()));throw e;}
  })();
  instances.set(key,creating);creating.catch(()=>instances.delete(key));
 }
 return instances.get(key);
}

export async function getAcceptancePortal(env){return (await getAcceptanceResources(env)).getPortal();}
