import { isIP } from 'node:net';

export const origin = 'https://www.premiereflow.com';
const productionSiteId = '6713e63f-8767-4448-85bc-e6f10519ad8c';

// Netlify invokes this scheduled worker internally, even before custom DNS moves.
// Its identity comes from the published project, independent of an HTTP hostname.
export function canSyncBusiness(env, context) {
  return context?.site?.id === productionSiteId
    && context.deploy?.context === 'production'
    && context.deploy.published === true
    && env.PF_ADMIN_ENABLED === 'true'
    && env.PF_SITE_URL === origin && env.PF_DATA_AUTHORITY === 'neon'
    && env.PF_STRIPE_MODE === 'live' && env.PF_STORAGE_PROVIDER === 'r2'
    && !env.PF_PREVIEW_SERVICE_ACCESS && env.PF_ENGINE_MODE !== 'neon_preview';
}

function isPublishedSite(context, siteOrigin) {
  return context?.deploy?.context === 'production'
    && context.deploy.published === true
    && context.site?.url === siteOrigin;
}

export function productionEnv(env, context) {
  if (!isPublishedSite(context, origin)) return null;
  if (env.PF_SITE_URL !== origin || env.PF_DATA_AUTHORITY !== 'neon' || env.PF_STORAGE_PROVIDER !== 'r2') return null;
  if (env.PF_PREVIEW_SERVICE_ACCESS || env.PF_ENGINE_MODE === 'neon_preview') return null;
  const handlesPayments = env.PF_CHECKOUT_ENABLED === 'true' || env.PF_STRIPE_WEBHOOK_ENABLED === 'true';
  if (handlesPayments && env.PF_STRIPE_MODE !== 'live') return null;
  return { ...env, VERCEL_ENV: 'production' };
}

function unavailable() {
  return new Response('This service is unavailable on this deployment.', {
    status: 503, headers: { 'Cache-Control': 'no-store' }
  });
}

// The caller selects the portal. Production binds this to the real application,
// while the isolated hosting test supplies a synthetic account and repository.
export async function forwardPublished(request, context, siteOrigin, portal) {
  const url = new URL(request.url);
  if (!isPublishedSite(context, siteOrigin) || url.origin !== siteOrigin
    || !url.pathname.startsWith('/api/') || !isIP(context.ip || '')) return unavailable();
  const headers = new Headers(request.headers);
  for (const name of ['forwarded', 'x-forwarded-for', 'x-forwarded-host',
    'x-forwarded-proto', 'x-real-ip', 'x-vercel-trusted-oidc-idp-token']) headers.delete(name);
  headers.set('x-real-ip', context.ip);
  return portal(new Request(request, { headers }));
}

export async function forward(request, context, env, getPortal) {
  const config = productionEnv(env, context);
  if (!config) return unavailable();
  return forwardPublished(request, context, origin, req => getPortal(config)(req));
}

export async function invokeMaintenance(siteOrigin, credential, portal) {
  const response = await portal(new Request(siteOrigin + '/api/internal/engine/maintenance', {
    headers: { authorization: 'Bearer ' + credential }
  }));
  if (!response.ok) throw new Error('Scheduled recovery did not return success');
  return response;
}

export async function scheduled(env, context, getPortal) {
  if (!isPublishedSite(context, origin)) return;
  if (!['neon_production_test', 'neon_production'].includes(env.PF_ENGINE_MODE)) return;
  const config = productionEnv(env, context);
  if (!config || !env.CRON_SECRET || env.CRON_SECRET.length < 32) {
    throw new Error('Published job recovery is not configured');
  }
  await invokeMaintenance(origin, env.CRON_SECRET, getPortal(config));
}
