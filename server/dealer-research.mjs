import {createHash, randomUUID} from 'node:crypto';
import {transaction} from './database.mjs';

export const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const normalizeName = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
export const normalizePhone = value => String(value || '').replace(/\D/g,'').replace(/^1(?=\d{10}$)/,'');
export function normalizeDomain(value) {
  if (!value) return null;
  try {
    const url = new URL(value.includes('://') ? value : 'https://' + value);
    return url.hostname.toLowerCase().replace(/^www\./,'') || null;
  } catch { return null; }
}
export function researchConfig(input = {}) {
  const defaults = {concurrency:3, leaseMs:240000, contactBudgetMs:180000, deepBudgetMs:360000,
    deepRetry:false, domainIntervalMs:3000, cacheMs:86400000, verificationDays:7,
    qualificationDays:14, dailyBudgetMicros:0, maxPages:8};
  const config = {...defaults,...input};
  for (const field of Object.keys(defaults).filter(k => k !== 'deepRetry')) {
    if (!Number.isSafeInteger(config[field]) || config[field] < 0) throw new Error('Invalid research limit ' + field);
  }
  if (config.concurrency < 1 || config.concurrency > 3 || config.leaseMs < config.contactBudgetMs + 15000 ||
      config.contactBudgetMs < 1000 || config.verificationDays < 1 || config.maxPages < 1 || config.domainIntervalMs < 1000)
    throw new Error('Unsafe research limits');
  return config;
}
export async function registerSource(db, source) {
  if (!source.id || !source.kind || !source.policyURL || !source.permissionBasis || !Number.isFinite(Date.parse(source.reviewedAt)))
    throw new Error('Reviewed source permission is required');
  const origins = (source.allowedOrigins || []).map(value => {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.origin !== value || url.username || url.password) throw new Error('Invalid source origin');
    return value;
  });
  await db.query(`INSERT INTO pf_research_source(id,kind,policy_url,permission_basis,reviewed_at,allowed_origins,enabled)
    VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO UPDATE SET
    kind=excluded.kind,policy_url=excluded.policy_url,permission_basis=excluded.permission_basis,
    reviewed_at=excluded.reviewed_at,allowed_origins=excluded.allowed_origins,enabled=excluded.enabled`,
    [source.id,source.kind,source.policyURL,source.permissionBasis,source.reviewedAt,origins,source.enabled === true]);
}
export async function evidence(db, businessId, sourceId, record) {
  if (!record.url || !record.kind || !record.sourceRecord || !record.confidence ||
      !Number.isFinite(Date.parse(record.observedAt)) || Date.parse(record.observedAt) > Date.now() + 60000)
    throw new Error('Evidence requires source, timestamp, type and confidence');
  if (record.kind==='qualification' && record.evidence?.activeInventory===true) {
    const sample=record.evidence.sample;
    if (!Array.isArray(sample) || !sample.length || sample.some(item=>!/^https:\/\//.test(item.url || '') ||
        !Number.isFinite(Date.parse(item.observedAt)) || Date.parse(item.observedAt)>Date.parse(record.observedAt)+60000))
      throw new Error('Active inventory requires dated listing evidence');
  }
  const id = fingerprint([businessId,sourceId,record.sourceRecord,record.kind,record.observedAt,record.evidence]);
  await db.query(`INSERT INTO pf_research_observation(fingerprint,business_id,source_id,source_record,url,
    observed_at,kind,evidence,confidence,cost_micros) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING`,
    [id,businessId,sourceId,record.sourceRecord,record.url,record.observedAt,record.kind,
      JSON.stringify(record.evidence),record.confidence,record.costMicros || 0]);
  return id;
}

// Imports and authenticated provider-event handlers call this same transactional entry point.
// An input record without contacts remains a business record.
export async function importBusiness(db, sourceId, record) {
  if (!record.name || !record.sourceRecord || !record.url || !record.observedAt) throw new Error('Incomplete discovery record');
  return transaction(db, async client => {
    // Serializes identity resolution across sources, including simultaneous webhooks.
    await client.query('SELECT pg_advisory_xact_lock(7101601)');
    const source = (await client.query('SELECT * FROM pf_research_source WHERE id=$1 AND enabled',[sourceId])).rows[0];
    if (!source) throw new Error('Source access has not been reviewed and enabled');
    const name = normalizeName(record.name), domain = normalizeDomain(record.website);
    const phone = normalizePhone(record.phone) || null;
    const addressKey = record.address ? normalizeName([record.address,record.city,record.region,record.country].join(' ')) : null;
    let matches = (await client.query(`SELECT DISTINCT b.* FROM pf_research_business b JOIN pf_research_observation o
      ON o.business_id=b.id WHERE o.source_id=$1 AND o.source_record=$2 AND o.kind='discovery'`,[sourceId,record.sourceRecord])).rows;
    if (!matches.length) matches = (await client.query(`SELECT DISTINCT b.* FROM pf_research_business b
      LEFT JOIN pf_research_location l ON l.business_id=b.id WHERE
      (b.name_key=$1 OR EXISTS(SELECT 1 FROM pf_research_observation alias
        WHERE alias.business_id=b.id AND alias.kind='discovery' AND
        regexp_replace(trim(regexp_replace(lower(alias.evidence->>'name'),'[^a-z0-9]+',' ','g')),'^dba ','')=$1)) AND
      (($2::text IS NOT NULL AND l.address_key=$2) OR
        ($3::text IS NOT NULL AND b.phone=$3 AND $4::text IS NOT NULL AND b.domain=$4
          AND ($2::text IS NULL OR l.address_key IS NULL)))`,[name,addressKey,phone,domain])).rows;
    if (matches.length > 1) throw new Error('Ambiguous business identity requires review');
    const prior = matches[0], id = prior?.id || randomUUID();
    // Conflicting addresses from an unchanged provider ID require review rather than overwriting a branch.
    if (prior && addressKey) {
      const places = (await client.query('SELECT address_key FROM pf_research_location WHERE business_id=$1 AND address_key IS NOT NULL',[id])).rows;
      if (places.length && !places.some(p => p.address_key === addressKey)) throw new Error('Source identity has conflicting location');
    }
    if (!prior) await client.query(`INSERT INTO pf_research_business(id,name,name_key,domain,phone,discovered_source)
      VALUES($1,$2,$3,$4,$5,$6)`,[id,record.name,name,domain,phone,sourceId]);
    else await client.query(`UPDATE pf_research_business SET domain=coalesce(domain,$2),phone=coalesce(phone,$3),updated_at=now() WHERE id=$1`,[id,domain,phone]);
    if (addressKey) await client.query(`INSERT INTO pf_research_location(id,business_id,address,address_key,city,region,country)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(business_id,address_key) DO NOTHING`,
      [randomUUID(),id,record.address,addressKey,record.city || null,record.region || null,record.country || null]);
    const observation = await evidence(client,id,sourceId,{...record,kind:'discovery',confidence:record.confidence || 'source_reported',evidence:record});
    for (const contact of record.contacts || []) await saveContact(client,id,contact,observation);
    return {id,created:!prior,observation};
  });
}
export async function saveContact(db, businessId, contact, provenance) {
  let value = String(contact.value || '').trim();
  if (!['email','phone','profile','form'].includes(contact.kind) || !value) throw new Error('Invalid contact');
  if (contact.kind === 'email') {
    value = value.toLowerCase();
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value)) throw new Error('Invalid email format');
  }
  if (contact.kind === 'phone') value = normalizePhone(value);
  await db.query(`INSERT INTO pf_research_contact(business_id,kind,value,provenance,ownership_supported)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT(business_id,kind,value) DO UPDATE SET
    provenance=CASE WHEN excluded.ownership_supported THEN excluded.provenance ELSE pf_research_contact.provenance END,
    ownership_supported=pf_research_contact.ownership_supported OR excluded.ownership_supported`,
    [businessId,contact.kind,value,provenance,contact.ownershipSupported === true]);
}
export async function verifyContact(db, businessId, email, result) {
  if (!['valid','invalid','catchall','unknown','unverifiable'].includes(result.status) || !result.provider || !result.evidenceId ||
      !Number.isFinite(Date.parse(result.at)) || Date.parse(result.at)>Date.now()+60000) throw new Error('Verification evidence is required');
  const updated = await db.query(`UPDATE pf_research_contact c SET verification=$3,verified_at=$4,
    verification_source=$5,verification_evidence=$6 WHERE business_id=$1 AND kind='email' AND value=$2
    AND (verified_at IS NULL OR verified_at<=$4) AND EXISTS(SELECT 1 FROM pf_research_observation o
      WHERE o.fingerprint=$6 AND o.business_id=c.business_id AND o.kind='verification') RETURNING value`,
    [businessId,email.toLowerCase(),result.status,result.at,result.provider,result.evidenceId]);
  return updated.rowCount === 1;
}
export async function importVerifications(db,{sourceId,runId,sourceURL,verifiedAt,records}) {
  if (!runId || !sourceURL || !Number.isFinite(Date.parse(verifiedAt)) || !Array.isArray(records))
    throw new Error('Verification import needs run identity and provider timestamp');
  const source=(await db.query("SELECT 1 FROM pf_research_source WHERE id=$1 AND kind='email_verifier' AND enabled",[sourceId])).rowCount;
  if (!source) throw new Error('Email verifier source review required');
  let updated=0,unmatched=0;
  for (const record of records) {
    const email=String(record.email || '').trim().toLowerCase();
    const contacts=(await db.query("SELECT business_id FROM pf_research_contact WHERE kind='email' AND value=$1",[email])).rows;
    if (!contacts.length) {unmatched++;continue;}
    const status=record.status==='catch_all' ? 'catchall' : record.status;
    if (!['valid','invalid','catchall','unknown','unverifiable'].includes(status)) throw new Error('Unrecognized verifier status');
    for (const contact of contacts) await transaction(db,async client=>{
      const proof=await evidence(client,contact.business_id,sourceId,{sourceRecord:runId+':'+email,
        url:sourceURL,observedAt:verifiedAt,kind:'verification',confidence:'provider_reported',evidence:record});
      if (await verifyContact(client,contact.business_id,email,{status,provider:sourceId,at:verifiedAt,evidenceId:proof})) updated++;
    });
  }
  return {updated,unmatched};
}
export async function linkParent(db,childId,parentId,observationId) {
  if (childId===parentId) throw new Error('A business cannot be its own parent');
  return transaction(db,async client=>{
    await client.query('SELECT pg_advisory_xact_lock(7101601)');
    const proof=(await client.query(`SELECT 1 FROM pf_research_observation WHERE fingerprint=$1 AND business_id=$2
      AND kind='parent_relationship' AND evidence->>'parentId'=$3`,[observationId,childId,parentId])).rowCount;
    if (!proof) throw new Error('Documented parent relationship required');
    const cycle=(await client.query(`WITH RECURSIVE parents AS (
      SELECT id,parent_id FROM pf_research_business WHERE id=$1 UNION
      SELECT b.id,b.parent_id FROM pf_research_business b JOIN parents p ON b.id=p.parent_id)
      SELECT 1 FROM parents WHERE id=$2`,[parentId,childId])).rowCount;
    if (cycle) throw new Error('Parent relationship would create a cycle');
    await client.query('UPDATE pf_research_business SET parent_id=$2 WHERE id=$1',[childId,parentId]);
  });
}

export async function protectedBusiness(db, id) {
  const result = await db.query(`SELECT
    EXISTS(SELECT 1 FROM pf_crm_suppression s WHERE s.value=b.domain OR s.value='@'||b.domain OR
      EXISTS(SELECT 1 FROM pf_research_contact c WHERE c.business_id=b.id AND c.kind='email'
        AND (s.value=c.value OR s.value=split_part(c.value,'@',2) OR s.value='@'||split_part(c.value,'@',2)))) AS suppressed,
    EXISTS(SELECT 1 FROM pf_customer a JOIN pf_user u ON u.id=a.user_id WHERE
      trim(regexp_replace(lower(a.display_name),'[^a-z0-9]+',' ','g'))=b.name_key OR
      (b.domain IS NOT NULL AND split_part(lower(u.email),'@',2)=b.domain) OR
      EXISTS(SELECT 1 FROM pf_research_contact c WHERE c.business_id=b.id AND c.kind='email' AND c.value=lower(u.email))) AS customer,
    EXISTS(SELECT 1 FROM pf_crm_contact r WHERE
      (EXISTS(SELECT 1 FROM pf_research_contact c WHERE c.business_id=b.id AND c.kind='email' AND c.value=r.email)
        OR trim(regexp_replace(lower(r.company),'[^a-z0-9]+',' ','g'))=b.name_key
        OR (b.domain IS NOT NULL AND (split_part(lower(r.email),'@',2)=b.domain OR
          regexp_replace(split_part(regexp_replace(lower(r.listing_url),'^https?://',''), '/',1),'^www\\.','')=b.domain)))
      AND (r.tier='A' OR r.hold_reason IS NOT NULL OR r.campaign_id IS NOT NULL
        OR EXISTS(SELECT 1 FROM pf_crm_message m WHERE m.contact_email=r.email))) AS protected
    FROM pf_research_business b WHERE b.id=$1`,[id]);
  const flags = result.rows[0];
  if (!flags) throw new Error('Business missing');
  return flags.suppressed ? 'suppressed' : flags.customer ? 'existing_customer' : flags.protected ? 'existing_relationship_or_hold' : null;
}
export async function eligibility(db, id, config = researchConfig()) {
  const blocked = await protectedBusiness(db,id);
  if (blocked) return {ready:false,reason:blocked};
  const business = (await db.query('SELECT * FROM pf_research_business WHERE id=$1',[id])).rows[0];
  if (business.state === 'disqualified' || business.state === 'suppressed') return {ready:false,reason:business.state};
  const active = (await db.query(`SELECT 1 FROM pf_research_observation WHERE business_id=$1 AND kind='qualification'
    AND observed_at >= now()-($2 * interval '1 day') AND evidence->>'activeInventory'='true'
    AND CASE WHEN jsonb_typeof(evidence->'sample')='array' THEN jsonb_array_length(evidence->'sample')>0 ELSE false END LIMIT 1`,[id,config.qualificationDays])).rowCount;
  if (!active) return {ready:false,reason:'current_inventory_evidence_required'};
  const contacts = (await db.query(`SELECT value FROM pf_research_contact WHERE business_id=$1 AND kind='email'
    AND ownership_supported AND verification='valid' AND verified_at>=now()-($2*interval '1 day')`,[id,config.verificationDays])).rows;
  return contacts.length ? {ready:true,reason:'eligible_for_review',emails:contacts.map(c=>c.value)} : {ready:false,reason:'fresh_verified_business_contact_required'};
}
export async function qualifyBusiness(db, id, config = researchConfig()) {
  const protectedReason = await protectedBusiness(db,id);
  if (protectedReason) {
    if (protectedReason==='suppressed') await db.query("UPDATE pf_research_business SET state='suppressed' WHERE id=$1",[id]);
    return {state:'held',reason:protectedReason};
  }
  const current = (await db.query(`SELECT * FROM pf_research_observation WHERE business_id=$1 AND kind='qualification'
    AND observed_at>=now()-($2*interval '1 day') ORDER BY observed_at DESC LIMIT 1`,[id,config.qualificationDays])).rows[0];
  const proof = current?.evidence;
  let state='unresolved',fit='unknown',need='unknown',confidence='unknown',reason=null;
  if (proof?.disqualifiedReason) {state='disqualified';reason=proof.disqualifiedReason;}
  else if (proof?.activeInventory === true && Array.isArray(proof.sample) && proof.sample.length && proof.sample.every(x=>x.url && x.observedAt)) {
    state='qualified';fit=proof.independent === true ? 'high' : 'medium';confidence=current.confidence;
    // Only a documented visual review establishes observed photography need.
    if (proof.photoReview?.finding && proof.photoReview?.sampleUrls?.length) need=proof.photoReview.finding;
    const contact=(await eligibility(db,id,config));
    if (contact.ready) state='email_verified';
    else {
      const alternative=(await db.query("SELECT 1 FROM pf_research_contact WHERE business_id=$1 AND kind IN ('phone','form','profile') AND ownership_supported LIMIT 1",[id])).rowCount;
      state=alternative ? 'alternative_contact_available' : 'needs_contact_research';
    }
  }
  await db.query(`UPDATE pf_research_business SET state=$2,fit=$3,observed_need=$4,confidence=$5,
    disqualified_reason=$6,updated_at=now() WHERE id=$1`,[id,state,fit,need,confidence,reason]);
  return {state,fit,need,confidence};
}

export async function enqueue(db, {lane,businessId=null,payload={},key,maxAttempts=3}) {
  if (!key) throw new Error('Stable research job key required');
  const result=await db.query(`INSERT INTO pf_research_job(id,dedupe_key,lane,business_id,payload,max_attempts)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(dedupe_key) DO NOTHING RETURNING id`,
    [randomUUID(),key,lane,businessId,JSON.stringify(payload),maxAttempts]);
  return result.rows[0]?.id || null;
}
export async function claim(db, lane, config = researchConfig()) {
  return transaction(db,async client=>{
    await client.query('SELECT pg_advisory_xact_lock(7101602)');
    await client.query(`UPDATE pf_research_job SET status=CASE WHEN attempt>=max_attempts THEN 'failed' ELSE 'queued' END,
      error='Worker lease expired',lease_token=NULL,lease_until=NULL,
      elapsed_ms=elapsed_ms+greatest(0,extract(epoch FROM (now()-started_at))*1000)::bigint
      WHERE status='running' AND lease_until<now()`);
    const count=(await client.query("SELECT count(*)::int n FROM pf_research_job WHERE status='running'")).rows[0].n;
    if (count>=config.concurrency) return null;
    const job=(await client.query(`SELECT j.* FROM pf_research_job j WHERE j.status='queued' AND j.available_at<=now()
      AND j.lane=$1 AND NOT EXISTS(SELECT 1 FROM pf_research_job r WHERE r.status='running' AND r.business_id=j.business_id)
      ORDER BY j.created_at,j.id FOR UPDATE SKIP LOCKED LIMIT 1`,[lane])).rows[0];
    if (!job) return null;
    const leaseToken=randomUUID();
    const leaseMs=job.payload.deep ? Math.max(config.leaseMs,config.deepBudgetMs+15000) : config.leaseMs;
    return (await client.query(`UPDATE pf_research_job SET status='running',attempt=attempt+1,started_at=now(),
      lease_until=now()+($3*interval '1 millisecond'),lease_token=$2 WHERE id=$1 RETURNING *`,[job.id,leaseToken,leaseMs])).rows[0];
  });
}
export async function finish(db,job,{result=null,error=null,blocked=false}={}) {
  const status=blocked ? 'blocked' : error ? (job.attempt>=job.max_attempts ? 'failed' : 'queued') : 'completed';
  const saved=await db.query(`UPDATE pf_research_job SET status=$3,result=$4,error=$5,finished_at=now(),
    elapsed_ms=elapsed_ms+greatest(0,extract(epoch FROM (now()-started_at))*1000)::bigint,
    available_at=now()+($6*interval '1 second'),lease_token=NULL,lease_until=NULL
    WHERE id=$1 AND lease_token=$2 AND status='running' AND lease_until>now() RETURNING id`,
    [job.id,job.lease_token,status,JSON.stringify(result),error,Math.min(3600,30*2**job.attempt)]);
  if (!saved.rowCount) throw new Error('Research lease lost');
}
export async function assertLease(db,job) {
  if (!(await db.query("SELECT 1 FROM pf_research_job WHERE id=$1 AND lease_token=$2 AND status='running' AND lease_until>now()",[job.id,job.lease_token])).rowCount)
    throw new Error('Research lease lost');
}

// Reserve the worst-case charge before dispatch. Ambiguous provider outcomes keep the
// entire reservation and require reconciliation. A retry cannot dispatch it again.
export async function reserveOperation(db,{key,provider,businessId=null,maxMicros},config = researchConfig()) {
  if (!key || !provider || !Number.isSafeInteger(maxMicros) || maxMicros<0) throw new Error('Bounded operation required');
  return transaction(db,async client=>{
    await client.query('SELECT pg_advisory_xact_lock(7101603)');
    if (businessId && await protectedBusiness(client,businessId)) throw new Error('Business is protected');
    const existing=(await client.query('SELECT * FROM pf_research_operation WHERE fingerprint=$1',[key])).rows[0];
    if (existing) return {created:false,operation:existing};
    const used=Number((await client.query(`SELECT coalesce(sum(coalesce(actual_micros,reserved_micros)),0) used
      FROM pf_research_operation WHERE status<>'cancelled' AND
      (reserved_at>=(date_trunc('day',now() AT TIME ZONE 'America/Los_Angeles') AT TIME ZONE 'America/Los_Angeles')
        OR status IN ('reserved','dispatched','uncertain'))`)).rows[0].used);
    if (used+maxMicros>config.dailyBudgetMicros) throw new Error('Daily research budget exhausted');
    const operation=(await client.query(`INSERT INTO pf_research_operation(fingerprint,provider,business_id,status,reserved_micros)
      VALUES($1,$2,$3,'reserved',$4) RETURNING *`,[key,provider,businessId,maxMicros])).rows[0];
    return {created:true,operation};
  });
}
export async function dispatchOperation(db,key,perform) {
  const operation=await transaction(db,async client=>{
    const row=(await client.query('SELECT * FROM pf_research_operation WHERE fingerprint=$1 FOR UPDATE',[key])).rows[0];
    if (!row || row.status!=='reserved') throw new Error('Operation already dispatched or needs reconciliation');
    if (row.business_id && await protectedBusiness(client,row.business_id)) throw new Error('Business is protected');
    await client.query("UPDATE pf_research_operation SET status='dispatched' WHERE fingerprint=$1",[key]);
    return row;
  });
  try {
    const outcome=await perform(operation);
    if (!Number.isSafeInteger(outcome.costMicros) || outcome.costMicros<0 || outcome.costMicros>Number(operation.reserved_micros))
      throw new Error('Provider cost must be reconciled');
    await db.query(`UPDATE pf_research_operation SET status='completed',actual_micros=$2,provider_id=$3,result=$4
      WHERE fingerprint=$1 AND status='dispatched'`,[key,outcome.costMicros,outcome.providerId || null,JSON.stringify(outcome.result)]);
    return outcome;
  } catch (error) {
    await db.query("UPDATE pf_research_operation SET status='uncertain' WHERE fingerprint=$1 AND status='dispatched'",[key]);
    throw error;
  }
}
export async function domainSlot(db,domain,intervalMs) {
  return transaction(db,async client=>{
    await client.query('SELECT pg_advisory_xact_lock(7101604)');
    const due=(await client.query('SELECT next_request_at FROM pf_research_domain WHERE domain=$1',[domain])).rows[0];
    const now=Date.now(), at=Math.max(now,Number(new Date(due?.next_request_at || 0)));
    await client.query(`INSERT INTO pf_research_domain(domain,next_request_at) VALUES($1,$2)
      ON CONFLICT(domain) DO UPDATE SET next_request_at=excluded.next_request_at`,[domain,new Date(at+intervalMs)]);
    return at-now;
  });
}
export async function researchReport(db, config=researchConfig()) {
  const businesses=(await db.query(`SELECT b.*,coalesce(jsonb_agg(DISTINCT jsonb_build_object('kind',c.kind,'value',c.value,
    'verification',c.verification,'verifiedAt',c.verified_at,'provenance',c.provenance)) FILTER(WHERE c.value IS NOT NULL),'[]') contacts
    FROM pf_research_business b LEFT JOIN pf_research_contact c ON c.business_id=b.id GROUP BY b.id ORDER BY b.created_at,b.name`)).rows;
  for (const business of businesses) business.enrollment=await eligibility(db,business.id,config);
  const bySource=(await db.query(`SELECT s.id,count(DISTINCT o.business_id)::int observed,
    count(DISTINCT b.id) FILTER(WHERE b.discovered_source=s.id)::int incremental_businesses,
    count(DISTINCT b.id) FILTER(WHERE b.discovered_source=s.id AND b.fit<>'unknown' AND b.state<>'disqualified')::int incremental_qualified
    FROM pf_research_source s LEFT JOIN pf_research_observation o ON o.source_id=s.id
    LEFT JOIN pf_research_business b ON b.id=o.business_id GROUP BY s.id ORDER BY s.id`)).rows;
  const jobs=(await db.query('SELECT lane,status,count(*)::int jobs,sum(elapsed_ms)::bigint elapsed_ms FROM pf_research_job GROUP BY lane,status')).rows;
  const spend=(await db.query(`SELECT coalesce(sum(actual_micros),0)::bigint actual_micros,
    coalesce(sum(reserved_micros) FILTER(WHERE status IN ('reserved','dispatched','uncertain')),0)::bigint outstanding_micros
    FROM pf_research_operation`)).rows[0];
  return {generatedAt:new Date().toISOString(),businesses,bySource,jobs,spend};
}
