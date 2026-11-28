// Release policy only: callers must persist owner-authenticated review receipts.
// Model PASS is necessary, never sufficient. Receipts bind exact source/output bytes.
export const qualityChecks=Object.freeze(['orientation','geometry','wheels','badges','mirrors','lightsGrilleTrim','paintAndCondition','glass','grounding','photographicRealism']);
export function qualityRelease({images,expectedCount,reviewer,reviewedAt}) {
 const reasons=[];
 if(!Number.isInteger(expectedCount)||expectedCount<1||expectedCount>10||!Array.isArray(images)||images.length!==expectedCount) reasons.push('IMAGE_COUNT');
 if(reviewer!=='nick@premiereflow.com'||!Number.isFinite(Date.parse(reviewedAt))) reasons.push('OWNER_REVIEW_REQUIRED');
 const seen=new Set();
 for(const [index,image] of (Array.isArray(images)?images:[]).entries()) {
  if(image.ordinal!==index||seen.has(image.ordinal)) reasons.push('IMAGE_SEQUENCE');seen.add(image.ordinal);
  if(!/^[a-f0-9]{64}$/.test(image.sourceSha256||'')||!/^[a-f0-9]{64}$/.test(image.outputSha256||'')) reasons.push('UNBOUND_IMAGE');
  if(image.automatedQA!=='PASS') reasons.push('AUTOMATED_QA_NOT_PASS');
  for(const key of qualityChecks) if(image.checks?.[key]!=='PASS') reasons.push(key+':'+index);
 }
 return {deliverable:reasons.length===0,decision:reasons.length?'HOLD':'APPROVED',reasons:[...new Set(reasons)]};
}
