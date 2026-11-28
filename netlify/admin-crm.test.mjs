import test from 'node:test';
import assert from 'node:assert/strict';
import {providerBody} from '../server/provider-message-body.mjs';
import {contactList,messages} from '../server/admin-crm-view.mjs';
test('HTML-only provider messages become inert text; plain bodies retain priority',()=>{
 assert.equal(providerBody({html:'<style>evil</style><p>Hello &amp; welcome</p><div>Actual message<br>Nick</div><script>alert(1)</script>'}),'Hello & welcome\nActual message\nNick');
 assert.equal(providerBody({text:'Actual plain body',html:'different'}),'Actual plain body');
 assert.equal(providerBody({}), '');
});
test('conversation escapes provider content and labels unavailable bodies',()=>{
 const markup=messages([{subject:'<script>bad</script>',body:'<img src=x onerror=bad>',mailbox:'sender@example.test'}]);
 assert.ok(!markup.includes('<script>'));assert.ok(!markup.includes('<img'));
 assert.match(messages([{subject:'Test'}]),/No draft has been substituted/);
});
test('contact list does not leak database bodies or raw fields',()=>{
 const html=contactList([{company:'Dealer',email:'a@example.test',draft_body:'PRIVATE DRAFT',body:'FULL BODY',suppressed:false}]);
 assert.ok(!html.includes('PRIVATE DRAFT'));assert.ok(!html.includes('FULL BODY'));assert.ok(!html.includes('false'));
 assert.match(html,/View conversation/);
});
