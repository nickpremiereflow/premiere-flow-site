import test from 'node:test';
import assert from 'node:assert/strict';
import {adminLogin,cookieNames,redirect,cookie} from '../server/admin-login.mjs';
test('admin return is absolute, query-free and preserves secure session cookies',async()=>{
 const origin='https://6b000f3b2641acc872827bbe--spectacular-paletas-1807b2.netlify.app';
 const request=new Request(origin+'/admin/logout?code=private&state=private');
 const response=await adminLogin({query:()=>{throw Error('no session to delete')}},{},origin).logout(request);
 assert.equal(response.status,303);assert.equal(response.headers.get('location'),origin+'/admin');
 assert.equal(new URL(response.headers.get('location')).search,'');
 assert.match(response.headers.get('set-cookie'),/__Host-pf-admin-session=; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=0/);
 const signedIn=redirect(new URL('/admin',origin).href,[cookie(cookieNames.state,'',0),cookie(cookieNames.session,'a'.repeat(43),14400)]);
 assert.equal(signedIn.headers.getSetCookie().length,2);
 assert.equal(signedIn.headers.get('location'),origin+'/admin');
});
