import {writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
export function buildAcceptanceOrigin(env) {
  if (env.PF_ACCEPTANCE_ENABLED !== 'true') return '';
  if (env.SITE_ID !== '6713e63f-8767-4448-85bc-e6f10519ad8c' || env.CONTEXT !== 'production' || !/^[a-f0-9]{24}$/.test(env.DEPLOY_ID || '')) throw Error('Acceptance build identity is invalid');
  const origin = `https://${env.DEPLOY_ID}--spectacular-paletas-1807b2.netlify.app`;
  if (env.DEPLOY_URL !== origin) throw Error('Acceptance build URL does not match provider deployment');
  return origin;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const origin = buildAcceptanceOrigin(process.env);
  await writeFile(new URL('./acceptance-deploy.mjs', import.meta.url), `export const acceptanceBuildOrigin = ${JSON.stringify(origin)};\n`);
}
