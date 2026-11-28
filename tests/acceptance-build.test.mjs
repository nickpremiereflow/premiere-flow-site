import test from 'node:test';
import assert from 'node:assert/strict';
import {buildAcceptanceOrigin} from '../netlify/bind-acceptance-deploy.mjs';
const id='6b000f3b2641acc872827bbe';
const origin=`https://${id}--spectacular-paletas-1807b2.netlify.app`;
const env={PF_ACCEPTANCE_ENABLED:'true',SITE_ID:'6713e63f-8767-4448-85bc-e6f10519ad8c',CONTEXT:'production',DEPLOY_ID:id,DEPLOY_URL:origin};
test('build binds only the exact provider-generated immutable URL',()=>{
 assert.equal(buildAcceptanceOrigin(env),origin);
 for(const change of [{SITE_ID:'other'},{DEPLOY_ID:'bad'},{DEPLOY_URL:'https://www.premiereflow.com'},{DEPLOY_URL:'https://another.netlify.app'},{CONTEXT:'deploy-preview'}]) assert.throws(()=>buildAcceptanceOrigin({...env,...change}));
});
test('normal release has no test-host authorization',()=>{
 assert.equal(buildAcceptanceOrigin({}), '');
 assert.equal(buildAcceptanceOrigin({...env,PF_ACCEPTANCE_ENABLED:'false'}), '');
});
