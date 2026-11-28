import {getDatabase} from '../../server/database.mjs';
import {reconcile} from '../../server/admin-sync.mjs';
import {canSyncBusiness} from '../host-boundary.mjs';
export const config={schedule:'*/5 * * * *'};
export default async function(_request,context){
  if (canSyncBusiness(process.env, context)) {
    await reconcile(getDatabase('admin'), process.env, {maxStreams:2});
  }
}
