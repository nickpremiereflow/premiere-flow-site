import { getDatabase } from '../server/database.mjs';
import { r2Store } from '../server/r2-store.mjs';

if (process.env.CONTEXT !== 'production') {
  console.log('Production connection check skipped outside the published build.');
} else {
  let database;
  let stage = 'site configuration';
  try {
    const env = process.env;
    if (env.PF_SITE_URL !== 'https://www.premiereflow.com' ||
        env.PF_DATA_AUTHORITY !== 'neon' || env.PF_STORAGE_PROVIDER !== 'r2') {
      throw new Error();
    }
    stage = 'session and recovery secrets';
    if ((env.BETTER_AUTH_SECRET || '').length < 32 || (env.CRON_SECRET || '').length < 32 ||
        env.BETTER_AUTH_SECRET === env.CRON_SECRET) throw new Error();

    stage = 'Production storage configuration';
    if (env.PF_R2_BUCKET !== 'premiereflow-production-media') throw new Error();
    r2Store({ ...env, VERCEL_ENV: 'production' });

    stage = 'pooled database URL';
    const connection = new URL(env.DATABASE_URL);
    if (!['postgresql:', 'postgres:'].includes(connection.protocol) ||
        connection.username !== 'pf_netlify_runtime' || !connection.password ||
        !connection.hostname.endsWith('.neon.tech') || !connection.hostname.includes('-pooler.') ||
        connection.pathname !== '/neondb' ||
        !['require', 'verify-full'].includes(connection.searchParams.get('sslmode'))) throw new Error();

    stage = 'database connection and permissions';
    database = getDatabase();
    const { rows: [permissions] } = await database.query(`
      SELECT current_user = 'pf_netlify_runtime' AND current_database() = 'neondb'
        AND NOT pg_has_role(current_user, 'neon_superuser', 'MEMBER')
        AND NOT has_schema_privilege('public','CREATE')
        AND NOT has_table_privilege('pf_legacy_record','SELECT')
        AND NOT has_table_privilege('pf_credit_ledger','DELETE')
        AND has_table_privilege('pf_customer','SELECT')
        AND has_table_privilege('pf_job','INSERT')
        AND has_function_privilege('pf_apply_engine_result(text,jsonb,text,jsonb)','EXECUTE')
        AND EXISTS (SELECT 1 FROM pf_media_budget WHERE namespace='production') AS accepted
    `);
    if (permissions?.accepted !== true) throw new Error();
    console.log('PremiereFlow Production check passed: restricted Neon connection, media schema, and secret configuration.');
  } catch (error) {
    const code = ['28P01', '42501', '42P01', 'ETIMEDOUT', 'ENOTFOUND'].includes(error?.code) ? ' (' + error.code + ')' : '';
    console.error('PremiereFlow Production check failed at ' + stage + code + '.');
    process.exitCode = 1;
  } finally {
    if (database) await database.end();
  }
}
