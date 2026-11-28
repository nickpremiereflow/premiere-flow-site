import {canonical,digest} from './repository.mjs';
import {makePayload} from './contracts.mjs';
import {HttpError,onlyKeys,shortText} from './http.mjs';
import {JOB_ID_PATTERN} from './access.mjs';
import {validateImageUrl} from './portal.mjs';
import {parseMediaUrl} from './media-contract.mjs';

const colors=new Set(['White (default)','Black','Gold','Red','Blue','Green']);
const placements=new Set(['No Logo','Bottom Left','Bottom Right','Top Right','Top Left']);
const errors={
  LISTING_PHOTO_COUNT_INVALID:[400,'Each listing requires 3–10 distinct photos of the same vehicle.'],
  DISTINCT_PHOTOS_REQUIRED:[400,'Choose distinct photos of the same vehicle; duplicate uploads are not accepted.'],
  ACCOUNT_UNAVAILABLE:[403,'This account is not accessible.'],
  JOB_NOT_FOUND:[404,'Listing not found.'],
  JOB_CONFLICT:[409,'This Job ID already belongs to a different request.'],
  NO_CREDITS:[409,'There are no available listing credits.'],
  JOB_NOT_RETRYABLE:[409,'This job is not ready to retry. Refresh its status first.'],
  ATTEMPT_INVALID:[409,'The retry limit has been reached or its attempt is invalid.'],
  ATTEMPT_CONFLICT:[409,'This job has already moved to another attempt.'],
  RETRY_CONFLICT:[409,'This job has already moved to another attempt.'],
  PAYLOAD_INVALID:[400,'The listing request is invalid.']
};

export function engineRequest(account,input,{mediaBaseURL}={}) {
  if (!account?.userId || !account?.accountId || !account?.email) throw new HttpError(403,'This account is not accessible.');
  if (!JOB_ID_PATTERN.test(input.jobId||'')) throw new HttpError(400,'The Job ID is invalid.');
  const identity={accountId:account.accountId,email:account.email,jobId:input.jobId.toLowerCase()};
  if(input.action==='retry') {
    onlyKeys(input,['action','jobId','expectedAttempt']);
    if(!Number.isInteger(input.expectedAttempt)||input.expectedAttempt<1||input.expectedAttempt>2) throw new HttpError(409,'This job is not ready to retry.');
  return makePayload('engine',{...identity,action:'retry',expectedAttempt:String(input.expectedAttempt)});
  }
  onlyKeys(input,['action','jobId','vehicleName','assetSource','showroomColor','logoPlacement','thumbnail','uploadcareUrl']);
  if(input.action!=='submit'||!colors.has(input.showroomColor)||!placements.has(input.logoPlacement)) throw new HttpError(400,'Choose a valid showroom and logo option.');
  const sourceUrl=mediaBaseURL?parseMediaUrl(mediaBaseURL,input.uploadcareUrl,{group:true}).url:validateImageUrl(input.uploadcareUrl,{group:true});
  const count=Number(sourceUrl.match(/~(\d+)\/$/)?.[1]);
  if(!Number.isInteger(count)||count<3||count>10)throw new HttpError(400,'Each listing requires 3–10 distinct photos of the same vehicle.','LISTING_PHOTO_COUNT_INVALID');
  return makePayload('engine',{
    ...identity,action:'submit',vehicleName:shortText(input.vehicleName,160,'Vehicle name'),
    assetSource:typeof input.assetSource==='string'?input.assetSource.slice(0,2000):'',
    showroomColor:input.showroomColor,logoPlacement:input.logoPlacement,
    thumbnail:mediaBaseURL?(input.thumbnail?parseMediaUrl(mediaBaseURL,input.thumbnail).url:''):validateImageUrl(input.thumbnail,{optional:true}),
    uploadcareUrl:mediaBaseURL?parseMediaUrl(mediaBaseURL,input.uploadcareUrl,{group:true}).url:validateImageUrl(input.uploadcareUrl,{group:true})
  });
}

// Preview acceptance wiring is restricted to one controlled account. Production
// cutover remains guarded until the callback, recovery and saved adapter pass.
export function engineDispatch(database,{mediaBaseURL}={}) {
  return {
    async enqueue(account,input) {
      const payload=engineRequest(account,input,{mediaBaseURL});
      try {
        const {rows:[row]}=await database.query('SELECT pf_enqueue_engine($1,$2,$3,$4,$5::jsonb) AS result',
          [account.accountId,account.userId,payload.jobId,digest(canonical(payload)),JSON.stringify(payload)]);
        if(!row?.result) throw new Error('Engine handoff missing');
        return row.result;
      } catch(error) {
        const mapped=errors[error.message];
        if(mapped) throw new HttpError(mapped[0],mapped[1],error.message);
        if(error.code==='23505') throw new HttpError(409,'This Job ID already belongs to a request.','JOB_CONFLICT');
        throw error;
      }
    },
    async claim(token,payload) {
      if(typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token)||!payload||typeof payload!=='object'||Array.isArray(payload)) return null;
      const {rows:[row]}=await database.query('SELECT pf_claim_engine($1,$2::jsonb) AS result',[digest(token),JSON.stringify(payload)]);
      return row?.result||null;
    }
  };
}
