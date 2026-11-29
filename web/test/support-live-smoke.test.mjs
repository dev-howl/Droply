// Production smoke check: verification branch only. No real credentials or customer data.
import test from 'node:test';
import assert from 'node:assert/strict';
const origin='https://dev-howl.github.io';
const base='https://zyppzqwqacvdnfiajbpp.supabase.co/functions/v1/';
const website=origin+'/Droply/';
const marker='DROPLY-SUPPORT-SMOKE-20261129-c7f99a4d';
const email='droply-activation-smoke-20261129@example.invalid';
const opts={signal:AbortSignal.timeout(20000)};
async function post(endpoint,body,headers={}) {
  return fetch(base+endpoint,{...opts,method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
}
test('live public website and admin login assets are served',async()=>{
  const home=await fetch(website,opts);
  assert.equal(home.status,200);
  assert.match(await home.text(),/chat-widget\.js/);
  const widget=await fetch(website+'chat-widget.js',opts);
  assert.equal(widget.status,200);
  assert.match(await widget.text(),/functions\/v1\/droply-chat/);
  const portal=await fetch(website+'portal/contact-inbox.html',opts);
  assert.equal(portal.status,200);
  assert.match(await portal.text(),/Support ticket requests/);
});
test('live chat accepts the new origin and returns guided help',async()=>{
  const preflight=await fetch(base+'droply-chat',{...opts,method:'OPTIONS',headers:{Origin:origin,'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'content-type'}});
  assert.equal(preflight.status,204);
  assert.equal(preflight.headers.get('access-control-allow-origin'),origin);
  const res=await post('droply-chat',{action:'chat',messages:[{role:'user',content:'My transfer is stuck'}]});
  assert.equal(res.status,200);
  assert.equal(res.headers.get('access-control-allow-origin'),origin);
  assert.match((await res.json()).reply,/disk space/i);
});
test('live ticket validation and explicit synthetic ticket creation',async()=>{
  const input={action:'ticket',name:'Droply automated verification',email,summary:marker+' — synthetic verification; not a real support request.',website:''};
  assert.equal((await post('droply-chat',{...input,email:'invalid'})).status,422);
  const res=await post('droply-chat',input);
  assert.equal(res.status,201);
  const data=await res.json();
  assert.equal(data.ok,true);
  assert.match(data.reference,/^[A-F0-9]{8}$/);
  console.log('Synthetic ticket reference:',data.reference);
});
test('live admin redirects correctly and rejects unauthorized inbox reads and writes',async()=>{
  const redirect=await fetch(base+'contact-admin',{...opts,redirect:'manual'});
  assert.equal(redirect.status,302);
  assert.equal(redirect.headers.get('location'),website+'portal/contact-inbox.html');
  const preflight=await fetch(base+'contact-admin?mode=tickets',{...opts,method:'OPTIONS',headers:{Origin:origin,'Access-Control-Request-Method':'GET','Access-Control-Request-Headers':'authorization,x-droply-admin'}});
  assert.equal(preflight.status,204);
  assert.equal(preflight.headers.get('access-control-allow-origin'),origin);
  const headers={Origin:origin,'X-Droply-Admin':'1'};
  for(const mode of ['tickets','messages','whoami']){
    const res=await fetch(base+'contact-admin?mode='+mode,{...opts,headers});
    assert.equal(res.status,401);
  }
  const res=await post('contact-admin?mode=ticket-status',{id:'00000000-0000-0000-0000-000000000000',status:'read'},{'X-Droply-Admin':'1',Authorization:'Bearer invalid'});
  assert.equal(res.status,401);
});
