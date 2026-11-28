import {getPortal} from '../../server/runtime.mjs';
import {scheduled} from '../host-boundary.mjs';
export const config={schedule:'*/15 * * * *'};
export default async(_request,context)=>scheduled(process.env,context,getPortal);
