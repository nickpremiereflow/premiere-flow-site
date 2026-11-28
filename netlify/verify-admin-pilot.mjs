import { strict as assert } from 'node:assert';
import { getDatabase } from '../server/database.mjs';
import { adminLogin, owner } from '../server/admin-login.mjs';
import { instantClient } from '../server/admin-mail.mjs';
import { origin } from './host-boundary.mjs';

// A one-release acceptance check for the approved ten-dealer pilot.
// Log counts or the failed operation. No mailbox contents or credentials belong in build logs.
if (process.env.CONTEXT === 'production') {
  const env = process.env;
  let pool;
  let stage = 'closed candidate configuration';
  try {
    assert.equal(env.PF_ADMIN_ENABLED, 'true');
    assert.equal(env.PF_SITE_URL, origin);
    assert.equal(env.PF_CHECKOUT_ENABLED, 'false');
    assert.equal(env.PF_SUBMISSIONS_ENABLED, 'false');
    const campaign = env.PF_CRM_CAMPAIGN_IDS;
    assert.match(campaign, /^[0-9a-f-]{36}$/);

    stage = 'Neon pilot roster';
    pool = getDatabase('crm-release');
    const {rows} = await pool.query("SELECT email FROM pf_crm_contact WHERE campaign_id = $1 UNION SELECT contact_email AS email FROM pf_crm_message WHERE campaign_id=$1 AND direction='sent'", [campaign]);
    const expected = new Set(rows.map(row => row.email.toLowerCase()));
    assert.ok(expected.size >= 10);

    stage = 'Instantly credential availability';
    assert.ok(env.PF_INSTANTLY_API_KEY?.trim());
    const call = instantClient(env);
    const cursors = new Set();
    let cursor;
    do {
      stage = 'Instantly campaign read';
      const page = await call('leads/list', {}, {campaign, limit:100, starting_after:cursor});
      stage = 'Instantly lead response format';
      assert.ok(Array.isArray(page.items));
      console.log('CRM received ' + page.items.length + ' lead rows; continuation supplied: ' + Boolean(page.next_starting_after) + '.');
      for (const lead of page.items) {
        stage = 'Instantly lead campaign identity';
        assert.equal(lead.campaign, campaign);
        stage = 'Instantly and Neon recipient identity';
        assert.ok(expected.delete(lead.email.toLowerCase()));
      }
      cursor = page.next_starting_after;
      if (cursor) {
        stage = 'Instantly lead pagination';
        assert.ok(!cursors.has(cursor) && cursors.size <= 10);
        cursors.add(cursor);
      }
    } while (cursor);
    stage = 'complete Instantly pilot membership';
    assert.equal(expected.size, 0);
    console.log('CRM pilot passed: all current unique Instantly campaign recipients match the approved Neon roster.');

    stage = 'Instantly suppression read';
    assert.ok(Array.isArray((await call('block-lists-entries', {limit:1})).items));
    stage = 'Instantly email read';
    assert.ok(Array.isArray((await call('emails', {
      eaccount:'nick@joinpremiereflow.com', email_type:'received', mode:'emode_all', limit:1
    })).items));
    console.log('CRM provider access passed: email history and suppression list are readable.');

    stage = 'Google sign-in initiation';
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      const response = await adminLogin(db, env, origin).start();
      assert.equal(response.status, 303);
      const target = new URL(response.headers.get('location'));
      assert.equal(target.origin, 'https://accounts.google.com');
      assert.equal(target.searchParams.get('redirect_uri'), origin + '/admin/callback');
      assert.equal(target.searchParams.get('login_hint'), owner);
      assert.equal(target.searchParams.get('code_challenge_method'), 'S256');
      assert.equal(target.searchParams.get('client_id'), env.PF_ADMIN_GOOGLE_CLIENT_ID);
      assert.ok(target.searchParams.get('state') && target.searchParams.get('nonce'));
      assert.match(response.headers.get('set-cookie') || '', /HttpOnly; Secure; SameSite=Lax/);
    } finally {
      try { await db.query('ROLLBACK'); } finally { db.release(); }
    }
    console.log('CRM login initiation passed: correct Google destination and callback. Temporary sign-in state rolled back.');
  } catch (error) {
    const detail = /^Provider HTTP \d{3}$/.test(error.message) ? ' (' + error.message + ')' : '';
    console.error('CRM release check stopped at ' + stage + detail + '.');
    process.exitCode = 1;
  } finally {
    if (pool) await pool.end();
  }
}
