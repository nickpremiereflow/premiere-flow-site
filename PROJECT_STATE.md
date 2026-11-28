# PremiereFlow project state — November 28, 2026

## Approved requirements
Paid listings accept 3–10 distinct photos of one vehicle, consuming one listing credit. Prices: $39 one-time Single; $299 one-time ten-listing Partner Pack; $499 monthly auto-renewing Unlimited. Optional branding included; preserve historical customer terms. All submitted images require source/output-bound QA and authenticated human approval before private delivery. Reject/correct defective images; preserve credit recovery, ownership and idempotency. No Production promotion before external acceptance. No new image R&D or unapproved purchases.

## Release source and rollback
Actual candidate: `launch/nov20-release/acceptance-candidate`. Its files match the November 21 corrected release archive byte-for-byte (184 archive entries). Archive SHA256: `8dedbc9bf3303b44adf3812f020186be90189be326abd89fdeb796f1ffbde909`.
Preview: https://6b028b67f0e25ec8fbf378ab--spectacular-paletas-1807b2.netlify.app
Netlify confirms a drop-upload build, November 21, 22:27 Pacific, five functions and 21 published files. Deployed dashboard HTML and upload adapter match local candidate hashes. This does not independently prove every deployed server file.
Existing repository: https://github.com/nickpremiereflow/premiere-flow-site ; recovery checkpoint branch `release/nov28-acceptance-checkpoint`, based on `codex/secure-customer-access` commit `8a483d3ca4b792c90618e63ee1a68e4b7073c2ce`. Remote recovered checkpoint: `e15b3c5d5f400c9b5d879b7825f59963ca1522d1`. Main remains unchanged. Private research datasets are excluded from repository checkpoint.
Production rollback recorded: deploy `6afcea6c433b676e8015941a`. Previous test Preview: `6b00e8d04e6fe1817a92410e`. Never promote acceptance-bound configuration to Production.

## Verified work and evidence
- Prior saved validation: 145/145 local tests; 3/7/10 review sizes, variable intake, duplicate/invalid-count rejection. Evidence: `launch/nov21-listing-correction/RELEASE.txt` and `unit-tests.txt`. External acceptance remains incomplete.
- November 28: authenticated test dashboard accessible. Single existing source-photo diagnostic reproduces interrupted upload before staging; no job submitted. Evidence: `launch/nov22-acceptance/upload-reproduced-nov28.png`.
- Source manifest: `launch/nov28-milestone/source-manifest.json`.
- Eight approved outreach contacts imported with saved copy; campaign Active, Monday–Friday 09:00–15:00 Pacific equivalent, cap 30. No new sends claimed. Billing warning persists, next retry displayed December 7; actual dispatch unverified. Evidence: `launch/outreach/nov30-monday/checkpoint.json`, `eight-imported.png`.

## Open defects and next tasks
P0 root cause confirmed: acceptance-boundary inherited the live PF_R2_BUCKET/key pair. Netlify points at premiereflow-production-media; its preflight returns HTTP 403, CORS not configured. The isolated preview bucket returns HTTP 204 for the same origin/headers. Local correction requires dedicated PF_ACCEPTANCE_R2_* settings and rejects missing or shared Production credentials. Regression failed before correction and 19 focused tests pass afterward. Deployment awaits securely connecting the existing Preview-only storage credential (Cloudflare reports active through December 12). Seven original Revuelto source files are not located; local and connected Drive keyword searches found no set. Do not substitute unrelated photos in acceptance or label a diagnostic as acceptance.
P1: Complete external checkout, processing, source-vs-output QA, review, secure ZIP/email, rejection/recovery and isolation verification; record real cost/time. Only then prepare Production cutover.
P1 sales: Preserve eight queued approvals; consolidate additional qualified recipients for approval. Verify provider timestamps after Monday dispatch, not imported status.

## Deferred
Image-engine experiments, redesigns, hosting migration, new lead-generator architecture and unrelated features.

Fix checkpoint: `c2feaa496e7acdc87cc2f18e8c849c8a9899312b` on the existing release branch. Consolidated local package: `launch/nov28-milestone/acceptance-storage-fixed.zip`, SHA256 `b901a78970fd73e39f4faf047b8041b7f25cc4b4eee6b5251d6ecc03d82f31c9`. User approved restricted one-week Preview bucket access and acceptance-only Netlify settings; private creation/save remains pending.

Public site verified November 28: HTTPS returns 200, apex redirects to www; displayed prices remain $49/$349/$999 and ten-photo language. Approved $39/$299/$499 and 3–10 photos are NOT live.

Current defect evidence: `launch/nov28-milestone/actual-bucket-preflight-headers.txt`, `actual-bucket-preflight-body.txt`, `cors-preflight-headers.txt`, `storage-isolation-before.txt`, `storage-isolation-after.txt`. No Production change; no processing or charge. Secure delivery and real seven-photo acceptance NOT RUN.
