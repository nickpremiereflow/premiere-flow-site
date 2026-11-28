import {acceptanceContext} from './acceptance-boundary.mjs';
import {acceptanceBuildOrigin} from './acceptance-deploy.mjs';
if(process.env.PF_ACCEPTANCE_ENABLED==='true'){
 let reason='unknown';
 const context={site:{id:process.env.SITE_ID},deploy:{id:process.env.DEPLOY_ID,context:process.env.CONTEXT,published:false},ip:'127.0.0.1'};
 const selected=acceptanceContext(new Request(acceptanceBuildOrigin+'/api/config'),process.env,context,{onReject:value=>reason=value});
 if(!selected)throw Error('Acceptance configuration rejected: '+reason);
 console.log('Acceptance isolated configuration PASS (no credentials printed)');
}
