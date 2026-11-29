import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';
import { normalizeEmail, parseSignupPayload, CONSENT_VERSION } from '../../supabase/functions/_shared/newsletter.ts';

const origin='https://dev-howl.github.io';
const root=new URL('../../supabase/functions/',import.meta.url);
async function fixture(name,{quotaAllowed=true,insertError=null,env={}}={}) {
  let handler;
  const calls=[],writes=[];
  const client={rpc:async(fn,args)=>{calls.push({fn,...args});return {data:quotaAllowed,error:null};},from:table=>({insert:async row=>{writes.push({table,row});return {error:insertError};}})};
  const source=(await readFile(new URL(name+'/index.ts',root),'utf8')).replace(/^import .*;\s*$/gm,'');
  runInNewContext(stripTypeScriptTypes(source),{Deno:{env:{get:k=>({SUPABASE_URL:'https://test.invalid',SUPABASE_SERVICE_ROLE_KEY:'mock-only-key',...env})[k]},serve:f=>{handler=f;}},createClient:()=>client,normalizeEmail,parseSignupPayload,CONSENT_VERSION,Headers,Request,Response,TextEncoder,TextDecoder,URLSearchParams,crypto,AbortSignal,console});
  const send=(body,opts={})=>handler(new Request('https://test.invalid/'+name,{method:opts.method??'POST',headers:{Origin:opts.origin??origin,'Content-Type':'application/json','X-Real-IP':'192.0.2.1'},...((opts.method??'POST')==='POST'?{body:JSON.stringify(body)}:{})}));
  return {send,calls,writes};
}
const contact={name:'Test user',email:'TEST@example.invalid',message:'This is a mock contact message.',website:''};
const newsletter={email:'TEST@example.invalid',consent:true,website:''};
for(const [name,body,table,quotaFn] of [['contact-send',contact,'contact_messages','contact_take_quota'],['newsletter-subscribe',newsletter,'newsletter_subscribers','newsletter_take_quota']]){
  test(name+' accepts new origin, refuses old origin and validates without writes',async()=>{
    const f=await fixture(name);
    const preflight=await f.send(null,{method:'OPTIONS'});
    assert.equal(preflight.status,204);
    assert.equal(preflight.headers.get('access-control-allow-origin'),origin);
    assert.equal((await f.send(body,{origin:'https://waterme1on7r-byte.github.io'})).status,403);
    assert.equal((await f.send({...body,email:'invalid'})).status,422);
    assert.equal((await f.send({...body,website:'bot'})).status,200);
    assert.equal(f.writes.length,0);
    assert.equal(f.calls.length,0);
  });
  test(name+' writes only to its existing private table after quota checks',async()=>{
    const f=await fixture(name);
    assert.equal((await f.send(body)).status,200);
    assert.equal(f.writes.length,1);
    assert.equal(f.writes[0].table,table);
    assert.equal(f.writes[0].row.email??f.writes[0].row.sender_email,'test@example.invalid');
    assert.equal(f.calls.length,3);
    assert.ok(f.calls.every(c=>c.fn===quotaFn));
    const limited=await fixture(name,{quotaAllowed:false});
    assert.equal((await limited.send(body)).status,429);
    assert.equal(limited.writes.length,0);
    assert.equal(limited.calls.length,1);
  });
}
test('newsletter requires explicit consent and keeps duplicate status private',async()=>{
  const f=await fixture('newsletter-subscribe',{insertError:{code:'23505'}});
  assert.equal((await f.send({...newsletter,consent:false})).status,422);
  const res=await f.send(newsletter);
  assert.equal(res.status,200);
  assert.equal((await res.json()).ok,true);
  assert.equal(f.writes[0].row.consent_version,CONSENT_VERSION);
});
