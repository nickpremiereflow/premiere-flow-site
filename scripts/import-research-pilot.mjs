import {registerSource, importBusiness, evidence, saveContact, importVerifications,
  qualifyBusiness, eligibility, fingerprint, enqueue} from '../server/dealer-research.mjs';

// Completed provider runs and manual observations are captured once. Re-importing
// this receipt performs no provider requests, purchases or campaign enrollment.
export async function importResearchPilot(db, pilot) {
  const source = {
    id: 'apify-dealer-discovery', kind: 'reviewed_export',
    policyURL: 'https://apify.com/samstorm/auto-dealer-lead-scraper',
    permissionBasis: 'Existing user-authorized Apify actor exports of public business records. Photos excluded.',
    reviewedAt: pilot.reviewedAt, allowedOrigins: [], enabled: true
  };
  await registerSource(db, source);
  await registerSource(db, {...source, id: 'manual-business-review',
    policyURL: 'https://www.hartfordautocenter.com/contact-us',
    permissionBasis: 'Manual review of published business contact and inventory facts. Automated retrieval remains disabled.'});
  await registerSource(db, {...source, id: 'apify-smtp-verifier', kind: 'email_verifier',
    policyURL: 'https://apify.com/maximedupre/smtp-email-verifier',
    permissionBasis: 'User-authorized existing email verifier. Provider results retained separately from ownership evidence.'});
  const imported = new Map();
  let created = 0;
  for (const arm of pilot.arms) {
    for (const row of arm.rows) {
      const match = row.address.match(/^(.*),\s*([^,]+),\s*([A-Z]{2})\s+(\d{5})/);
      if (!match) throw new Error('Pilot address needs explicit mapping');
      const result = await importBusiness(db, source.id, {
        name: row.name, website: row.website, phone: row.phone,
        address: match[1], city: match[2], region: match[3], country: 'US',
        sourceRecord: fingerprint([row.name.toLowerCase(), row.address.toLowerCase()]),
        url: row.mapsUrl || arm.sourceURL, observedAt: arm.observedAt,
        contacts: [
          ...(row.email ? [{kind: 'email', value: row.email, ownershipSupported: false}] : []),
          ...(row.phone ? [{kind: 'phone', value: row.phone, ownershipSupported: false}] : [])
        ],
        raw: row, runId: arm.runId, territory: 'Hartford, CT'
      });
      if (result.created) created++;
      imported.set(row.name.toLowerCase(), result.id);
      if (row.category === 'Credit union') {
        await evidence(db, result.id, source.id, {kind: 'qualification',
          sourceRecord: arm.runId + ':category', url: arm.sourceURL, observedAt: arm.observedAt,
          confidence: 'provider_reported', evidence: {disqualifiedReason: 'Source category is Credit union'}});
      }
    }
    // Preserve displayed precision. The additional half-cent reservation safely
    // covers rounding until an exact provider charge receipt is available.
    await db.query(`INSERT INTO pf_research_operation
      (fingerprint,provider,status,reserved_micros,provider_id,result)
      VALUES($1,'apify','uncertain',$2,$3,$4) ON CONFLICT DO NOTHING`,
      ['apify-run:' + arm.runId, Math.round(arm.costDisplayedUSD * 1e6) + 5000, arm.runId,
        JSON.stringify({runStatus: 'succeeded', costStatus: 'displayed_rounded',
          costDisplayedUSD: arm.costDisplayedUSD, sourceURL: arm.sourceURL,
          durationSeconds: arm.durationSeconds, safeToReplay: false})]);
  }
  const recovered = pilot.recovered;
  const businessId = imported.get(recovered.name.toLowerCase());
  if (!businessId) throw new Error('Recovered contact has no matching discovered business');
  const contactProof = await evidence(db, businessId, 'manual-business-review', {
    sourceRecord: recovered.contact.url, url: recovered.contact.url,
    kind: 'contact_publication', observedAt: recovered.contact.observedAt,
    confidence: 'official_business_page', evidence: recovered.contact
  });
  for (const contact of [
    {kind: 'email', value: recovered.contact.email},
    {kind: 'phone', value: recovered.contact.phone},
    {kind: 'form', value: recovered.contact.url}
  ]) await saveContact(db, businessId, {...contact, ownershipSupported: true}, contactProof);
  await evidence(db, businessId, 'manual-business-review', {
    ...recovered.qualification, sourceRecord: recovered.qualification.url,
    kind: 'qualification', confidence: 'official_business_page'
  });
  const verifier = pilot.verifier;
  const verification = await importVerifications(db, {
    sourceId: 'apify-smtp-verifier', runId: verifier.runId, sourceURL: verifier.sourceURL,
    verifiedAt: verifier.observedAt, records: verifier.rows
  });
  await db.query(`INSERT INTO pf_research_operation
    (fingerprint,provider,status,reserved_micros,provider_id,result)
    VALUES($1,'apify','uncertain',5000,$2,$3) ON CONFLICT DO NOTHING`,
    ['apify-run:' + verifier.runId, verifier.runId,
      JSON.stringify({runStatus: 'succeeded', costStatus: 'displayed_rounded',
        costDisplayedUSD: verifier.costDisplayedUSD, sourceURL: verifier.sourceURL,
        durationSeconds: verifier.durationSeconds, safeToReplay: false})]);
  for (const id of new Set(imported.values())) {
    await qualifyBusiness(db, id);
    await enqueue(db, {lane: 'qualification', businessId: id,
      key: 'pilot-evidence-review:' + id, payload: {sourceId: source.id}});
  }
  return {created, businesses: new Set(imported.values()).size, verification,
    recoveredEligibility: await eligibility(db, businessId), providerCalls: 0, messagesSent: 0};
}
