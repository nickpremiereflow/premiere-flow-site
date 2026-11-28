import { createHash } from 'node:crypto';
import { AwsClient } from '../server/vendor/aws4fetch.mjs';
import { r2Store } from '../server/r2-store.mjs';

// A single private, one-pixel image. It has no customer, job or credit record.
const checkKey = 'v1/production/acbe722b-4852-4122-997a-947b289ab270';
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOQkJAAAACUAEl+4KQOAAAAAElFTkSuQmCC', 'base64');

async function checkDenial(response, kind) {
  // Some S3 frontends return InvalidArgument when the signature is absent.
  // A generic error page, redirect, success, or transient failure proves nothing.
  const message = await response.text();
  const code = /<Code>([A-Za-z]{1,48})<\/Code>/.exec(message)?.[1] || 'unknown';
  const reason = /<Message>([^<]*)<\/Message>/.exec(message)?.[1] || '';
  const authorizationError = /signatur|authenticat|authoriz|access denied|credential|request has expired/i.test(reason);
  const rejected = [401,403].includes(response.status)
    || (response.status === 400 && code !== 'unknown' && authorizationError)
    || (kind === 'unsigned' && response.status === 404 && code === 'NoSuchKey');
  console.log('Private media ' + kind + ' response: HTTP ' + response.status + ', S3 code ' + code + '.');
  if (!rejected) throw new Error();
}

async function verifyObject(env) {
  const settings = {...env, VERCEL_ENV: 'production'};
  const store = r2Store(settings);
  const options = {redirect:'error', signal:AbortSignal.timeout(15000)};
  let stage = 'private image creation';
  try {
    const put = await store.upload(checkKey, {mime:'image/png', bytes:pixel.length});
    const written = await fetch(put.url, {...options, method:'PUT', headers:put.headers, body:pixel});
    await written.body?.cancel();
    if (!written.ok && written.status !== 412) throw new Error();
    stage = 'stored file integrity';
    const meta = await store.head(checkKey);
    const stored = await store.read(checkKey, {maxBytes:pixel.length});
    if (meta.mime !== 'image/png' || meta.bytes !== pixel.length || !stored.body.equals(pixel)) throw new Error();
    stage = 'authorized private download';
    const {url} = await store.download(checkKey, {attachment:true, filename:'storage-check.png', expiry:60});
    const download = await fetch(url, {...options, signal:AbortSignal.timeout(10000)});
    if (download.status !== 200 || !download.headers.get('content-disposition')?.includes('storage-check.png')
      || !Buffer.from(await download.arrayBuffer()).equals(pixel)) throw new Error();
    stage = 'unsigned access denial';
    const unsigned = new URL(url);
    unsigned.search = '';
    const publicResponse = await fetch(unsigned, {...options, redirect:'manual', signal:AbortSignal.timeout(10000)});
    await checkDenial(publicResponse, 'unsigned');
    stage = 'expired access denial';
    const past = r2Store(settings, {now:() => Date.now() - 3600000});
    const expired = await past.download(checkKey, {expiry:60});
    const denied = await fetch(expired.url, {...options, signal:AbortSignal.timeout(10000)});
    await checkDenial(denied, 'expired');
    console.log('Production R2 passed: private image stored, bytes verified, temporary download worked, unsigned and expired links denied.');
  } catch {
    // The storage SDK may put a signed URL in an error. Log only the failed step.
    throw new Error('Production R2 verification stopped at ' + stage + '.');
  }
}

const expectedReceivers = {
  PF_MAKE_ENGINE_URL: '306e01832a03dac655f772acc1a4f2d18ba532d35230de8b8bba85ab91b17658',
  PF_MAKE_SERVICES_URL: '9f39a02bd305b5684b7bb181c091a0ac0fc58a3b3c37e939319a3d0d5249e528',
};

// This one-time cutover check compares destinations without invoking either workflow.
async function verifyServices(env) {
  for (const [field, expected] of Object.entries(expectedReceivers)) {
    const digest = createHash('sha256').update(env[field] || '').digest('hex');
    if (digest !== expected) throw new Error(field + ' does not match its Production receiver.');
  }

  if (!/^[0-9a-f]{32}$/.test(env.PF_R2_ACCOUNT_ID || '') ||
      env.PF_R2_BUCKET !== 'premiereflow-production-media') {
    throw new Error('The Production storage destination is missing or incorrect.');
  }
  const origin = 'https://' + env.PF_R2_ACCOUNT_ID + '.r2.cloudflarestorage.com';
  const listUrl = new URL('/' + env.PF_R2_BUCKET, origin);
  // An unused prefix keeps the authenticated read independent of customer data.
  listUrl.searchParams.set('list-type', '2');
  listUrl.searchParams.set('prefix', '_pf_connection_check/');
  listUrl.searchParams.set('max-keys', '1');
  let status;
  try {
    const signer = new AwsClient({
      accessKeyId: env.PF_R2_ACCESS_KEY_ID,
      secretAccessKey: env.PF_R2_SECRET_ACCESS_KEY,
      service: 's3', region: 'auto', retries: 0
    });
    const request = await signer.sign(listUrl, { method: 'GET' });
    const response = await fetch(request, { redirect: 'error', signal: AbortSignal.timeout(12000) });
    status = response.status;
    await response.body?.cancel();
  } catch {
    throw new Error('The private R2 storage connection could not be verified.');
  }
  if (status !== 200) throw new Error('Private Production R2 access returned HTTP ' + status + '.');
  console.log('Cutover check passed: both Make destinations match and private Production R2 reads work.');
  await verifyObject(env);
  if (env.PF_CHECKOUT_ENABLED === 'false' && env.PF_SUBMISSIONS_ENABLED === 'false'
      && env.PF_STRIPE_WEBHOOK_ENABLED === 'true') {
    console.log('Staging verified: new purchases and submissions paused; trusted payment receipts enabled.');
  }
}

if (process.env.CONTEXT === 'production') {
  try {
    await verifyServices(process.env);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
