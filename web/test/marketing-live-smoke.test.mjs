// One-time live verification. No production records are created.
import test from 'node:test';
import assert from 'node:assert/strict';
const origin='https://dev-howl.github.io';
const base='https://zyppzqwqacvdnfiajbpp.supabase.co/functions/v1/';
for(const [name,payload] of [['contact-send',{name:'Test',email:'invalid',message:'This should not be stored.'}],['newsletter-subscribe',{email:'test@example.invalid',consent:false}]]){
  test('live '+name+' accepts current site and rejects invalid submissions',async()=>{
    const url=base+name;
    const pre=await fetch(url,{method:'OPTIONS',headers:{Origin:origin,'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'content-type'},signal:AbortSignal.timeout(20000)});
    assert.equal(pre.status,204);
    assert.equal(pre.headers.get('access-control-allow-origin'),origin);
    const bad=await fetch(url,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(20000)});
    assert.equal(bad.status,422);
    assert.equal(bad.headers.get('access-control-allow-origin'),origin);
    assert.equal((await bad.json()).ok,false);
  });
}
