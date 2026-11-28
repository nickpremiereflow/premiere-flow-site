import Stripe from 'stripe';
import { offers } from '../server/offers.mjs';

const expectedAccount = 'acct_1TJRkHLrMwiluTIf';

if (process.env.CONTEXT === 'production') {
  let stage = 'Production payment credential configuration';
  try {
    const env = process.env;
    if (env.PF_STRIPE_MODE !== 'live' || env.PF_STRIPE_ACCOUNT_ID !== expectedAccount ||
        !/^rk_live_[A-Za-z0-9]+$/.test(env.STRIPE_SECRET_KEY || '') ||
        !/^whsec_[A-Za-z0-9]+$/.test(env.STRIPE_WEBHOOK_SECRET || '')) throw new Error();

    const stripe = new Stripe(env.STRIPE_SECRET_KEY, {
      apiVersion: '2026-09-30.endive', maxNetworkRetries: 1, timeout: 12000
    });
    stage = 'restricted account read';
    const account = await stripe.accounts.retrieve();
    if (account.id !== expectedAccount) throw new Error();

    for (const [plan, offer] of Object.entries(offers).filter(([,offer])=>!offer.checkoutDisabled)) {
      stage = 'published price read for ' + plan;
      const price = await stripe.prices.retrieve(offer.priceId);
      const periodMatches = offer.mode === 'subscription'
        ? price.type === 'recurring' && price.recurring?.interval === 'month' && price.recurring.interval_count === 1
        : price.type === 'one_time';
      if (!price.active || !price.livemode || price.currency !== 'usd' ||
          price.unit_amount !== offer.amount || !periodMatches) throw new Error();
    }
    console.log('Production payment access passed: correct live account and all three approved prices.');
  } catch {
    console.error('Production payment access failed at ' + stage + '.');
    process.exitCode = 1;
  }
}
