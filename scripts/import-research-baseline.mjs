import {registerSource, importBusiness, qualifyBusiness} from '../server/dealer-research.mjs';
import {ctSource, ctDealer} from '../server/dealer-sources.mjs';

// Import captured source evidence through the same idempotent path as live workers.
// Snapshot dates describe the capture, and never refresh contact verification.
export async function importResearchBaseline(db, {registry, historical}) {
  const snapshotDate = new Date(historical.asOf).toISOString();
  const existingSource = {
    id: 'existing-reviewed-list',
    kind: 'reviewed_export',
    policyURL: 'https://www.premiereflow.com',
    permissionBasis: 'Existing private PremiereFlow research with retained original published source links.',
    reviewedAt: registry.retrievedAt,
    allowedOrigins: [],
    enabled: true
  };
  await registerSource(db, existingSource);
  await registerSource(db, {...existingSource, id: 'existing-unresolved-searches'});
  await registerSource(db, ctSource);
  let existingCreated = 0;
  for (const row of [...historical.pilot, ...historical.reserve]) {
    const result = await importBusiness(db, existingSource.id, {
      name: row.dealership,
      sourceRecord: row.email,
      website: row.website,
      url: row.source,
      observedAt: snapshotDate,
      confidence: 'historical_review',
      locationText: row.location,
      contacts: [{kind: 'email', value: row.email, ownershipSupported: true}],
      raw: row
    });
    if (result.created) existingCreated++;
  }
  for (const row of historical.research) {
    await importBusiness(db, 'existing-unresolved-searches', {
      name: row.domain,
      sourceRecord: row.domain,
      website: row.source,
      url: row.source,
      observedAt: snapshotDate,
      confidence: 'unconfirmed_business_identity',
      businessName: null,
      searchTitle: row.title,
      contacts: [],
      raw: row
    });
  }
  let registryCreated = 0;
  let dealerRows = 0;
  const registryBusinesses = new Set();
  for (const row of registry.rows) {
    const record = ctDealer(row, registry.retrievedAt);
    if (!record) continue;
    dealerRows++;
    const result = await importBusiness(db, ctSource.id, record);
    registryBusinesses.add(result.id);
    if (result.created) registryCreated++;
  }
  for (const id of registryBusinesses) await qualifyBusiness(db, id);
  return {
    existingCreated,
    registryRawRows: registry.rows.length,
    dealerRows,
    registryCreated,
    registryBusinesses: registryBusinesses.size,
    networkCalls: 0,
    paidCalls: 0
  };
}
