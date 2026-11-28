-- Forward-only function replacement. No balances, past jobs or delivered assets rewritten.
BEGIN;
CREATE OR REPLACE FUNCTION pf_review_complete(p_job uuid,p_attempt integer) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT j.expected_images BETWEEN 3 AND 10 AND count(r.*)=j.expected_images AND count(DISTINCT r.source_sha256)=j.expected_images AND bool_and(COALESCE(
 r.decision='APPROVED' AND r.reviewer='nick@premiereflow.com' AND r.automated_qa->>'status'='PASS'
 AND r.checks @> '{"orientation":"PASS","geometry":"PASS","wheels":"PASS","badges":"PASS","mirrors":"PASS","lightsGrilleTrim":"PASS","paintAndCondition":"PASS","glass":"PASS","grounding":"PASS","photographicRealism":"PASS"}'::jsonb
 AND s.sha256=r.source_sha256 AND o.sha256=r.output_sha256 AND s.state='verified' AND o.state='verified',false))
 FROM pf_job j LEFT JOIN pf_image_review r ON r.job_id=j.job_id AND r.attempt=p_attempt
 LEFT JOIN pf_media_object s ON s.object_id=r.source_object LEFT JOIN pf_media_object o ON o.object_id=r.output_object
 WHERE j.job_id=p_job AND j.attempt_count=p_attempt GROUP BY j.expected_images;
$$;
CREATE OR REPLACE FUNCTION pf_enqueue_engine(p_account text,p_user text,p_job uuid,p_fingerprint text,p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE c pf_customer; j pf_job; d pf_engine_dispatch; n integer; unlimited boolean;
        expected integer; source_count integer; source_group pf_media_group;
BEGIN
 SELECT * INTO c FROM pf_customer WHERE account_id=p_account AND user_id=p_user AND status='active' FOR UPDATE;
 IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM pf_membership WHERE account_id=p_account AND user_id=p_user AND active AND role='owner') THEN RAISE EXCEPTION 'ACCOUNT_UNAVAILABLE'; END IF;
 IF p_job IS NULL OR p_fingerprint IS NULL OR p_fingerprint !~ '^[0-9a-f]{64}$' OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object'
    OR (p_payload->>'jobId') IS DISTINCT FROM p_job::text OR (p_payload->>'accountId') IS DISTINCT FROM p_account
    OR (p_payload->>'email') IS DISTINCT FROM (SELECT email FROM pf_user WHERE id=p_user)
    OR COALESCE(p_payload->>'action','') NOT IN ('submit','retry') THEN RAISE EXCEPTION 'PAYLOAD_INVALID'; END IF;
 SELECT * INTO j FROM pf_job WHERE job_id=p_job FOR UPDATE;
 IF FOUND AND j.account_id<>p_account THEN RAISE EXCEPTION 'JOB_CONFLICT'; END IF;
 IF p_payload->>'action'='submit' THEN
   IF j.job_id IS NOT NULL THEN
     IF j.fingerprint<>p_fingerprint OR j.payload<>p_payload THEN RAISE EXCEPTION 'JOB_CONFLICT'; END IF;
     RETURN jsonb_build_object('jobId',p_job,'attempt',j.attempt_count,'status',j.status,'created',false);
   END IF;
   IF COALESCE(p_payload->>'vehicleName','')='' OR COALESCE(p_payload->>'expectedAttempt','')<>'' THEN RAISE EXCEPTION 'PAYLOAD_INVALID'; END IF;
   IF position('/api/media/groups/' in COALESCE(p_payload->>'uploadcareUrl',''))>0 THEN
     SELECT * INTO source_group FROM pf_media_group WHERE canonical_url=p_payload->>'uploadcareUrl'
       AND account_id=p_account AND kind='source' AND state='sealed' FOR UPDATE;
     IF NOT FOUND OR source_group.job_id IS NOT NULL THEN RAISE EXCEPTION 'PAYLOAD_INVALID'; END IF;
     source_count:=source_group.expected_files;
     IF (SELECT count(DISTINCT sha256) FROM pf_media_object WHERE group_id=source_group.group_id AND role='source' AND state='verified')<>source_count THEN RAISE EXCEPTION 'DISTINCT_PHOTOS_REQUIRED'; END IF;
     IF (SELECT count(*) FROM pf_media_object WHERE group_id=source_group.group_id AND account_id=p_account
           AND role='source' AND state='verified' AND ordinal<source_count)<>source_count
        OR (SELECT count(*) FROM pf_media_object WHERE group_id=source_group.group_id AND account_id=p_account
           AND role='source_preview' AND declared_mime='image/jpeg' AND state='verified' AND ordinal<source_count)<>source_count
        OR NOT EXISTS(SELECT 1 FROM generate_series(0,source_count-1) i WHERE p_payload->>'thumbnail'=source_group.canonical_url||'nth/'||i||'/')
       THEN RAISE EXCEPTION 'PAYLOAD_INVALID'; END IF;
   ELSE
     IF COALESCE(p_payload->>'uploadcareUrl','') !~ '^https://5zzyp2gsg2[.]ucarecd[.]net/[0-9a-f-]{36}~([1-9]|10)/$'
       THEN RAISE EXCEPTION 'PAYLOAD_INVALID'; END IF;
     source_count:=substring(p_payload->>'uploadcareUrl' FROM '~([0-9]+)/$')::integer;
   END IF;
   IF source_count NOT BETWEEN 3 AND 10 THEN RAISE EXCEPTION 'LISTING_PHOTO_COUNT_INVALID'; END IF;
   INSERT INTO pf_job(job_id,account_id,fingerprint,payload,vehicle_name,showroom_color,logo_placement,logo_url,source_url,thumbnail_url,expected_images)
     VALUES(p_job,p_account,p_fingerprint,p_payload,p_payload->>'vehicleName',p_payload->>'showroomColor',p_payload->>'logoPlacement',
       CASE WHEN p_payload->>'logoPlacement'='No Logo' THEN '' ELSE c.logo_url END,p_payload->>'uploadcareUrl',COALESCE(p_payload->>'thumbnail',''),source_count);
   IF source_group.group_id IS NOT NULL THEN
     UPDATE pf_media_group SET job_id=p_job WHERE group_id=source_group.group_id;
   END IF;
   n:=1;
 ELSE
   IF j.job_id IS NULL THEN RAISE EXCEPTION 'JOB_NOT_FOUND'; END IF;
   IF COALESCE(p_payload->>'expectedAttempt','') !~ '^[1-2]$' THEN RAISE EXCEPTION 'ATTEMPT_INVALID'; END IF;
   expected:=(p_payload->>'expectedAttempt')::integer;
   n:=expected+1;
   -- A duplicate request for attempt N never starts attempt N+1.
   SELECT * INTO d FROM pf_engine_dispatch WHERE job_id=p_job AND attempt=n;
   IF FOUND THEN
     IF d.payload<>p_payload THEN RAISE EXCEPTION 'JOB_CONFLICT'; END IF;
     RETURN jsonb_build_object('jobId',p_job,'attempt',j.attempt_count,'status',j.status,'created',false);
   END IF;
   IF j.attempt_count<>expected THEN RAISE EXCEPTION 'ATTEMPT_CONFLICT'; END IF;
   -- Retry transports carry no new source, showroom, branding or email behavior.
   IF EXISTS(SELECT 1 FROM jsonb_each_text(p_payload) x WHERE x.key IN ('vehicleName','assetSource','showroomColor','logoPlacement','thumbnail','uploadcareUrl') AND x.value<>'') THEN RAISE EXCEPTION 'PAYLOAD_INVALID'; END IF;
 END IF;
 SELECT EXISTS(SELECT 1 FROM pf_subscription WHERE account_id=p_account AND status IN ('active','past_due','canceled') AND paid_through>now()) INTO unlimited;
 IF NOT pf_reserve_credit(p_account,p_job,n,unlimited) THEN RAISE EXCEPTION 'RESERVATION_CONFLICT'; END IF;
 INSERT INTO pf_engine_dispatch(job_id,attempt,account_id,payload) VALUES(p_job,n,p_account,p_payload);
 INSERT INTO pf_audit_event(event_key,account_id,actor_user_id,job_id,action,details)
   VALUES('engine.accept:'||p_job||':'||n,p_account,p_user,p_job,'job.accepted',jsonb_build_object('attempt',n,'source','authenticated_portal'));
 SELECT * INTO j FROM pf_job WHERE job_id=p_job;
 RETURN jsonb_build_object('jobId',p_job,'attempt',n,'status',j.status,'created',true);
END; $$;

INSERT INTO pf_schema_migration(version) VALUES('019-variable-listing-size') ON CONFLICT DO NOTHING;
COMMIT;
