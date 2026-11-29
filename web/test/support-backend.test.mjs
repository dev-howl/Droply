import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { stripTypeScriptTypes } from 'node:module';

const root = new URL('../../supabase/functions/', import.meta.url);
const ORIGIN = 'https://dev-howl.github.io';
const OLD = 'https://waterme1on7r-byte.github.io';
const ID = '8cf3c816-d9a6-4c54-81cf-32e15b3c7541';
const TEST_PASSWORD = 'mock-only-password';
const read = name => readFile(new URL(name, root), 'utf8');
const guideSource = (await read('droply-chat/guide.ts')).replace('export function getSupportReply','function getSupportReply');
const guide = runInNewContext(guideSource + '\ngetSupportReply;');

function fixture() {
  const tables = {
    support_tickets: [],
    contact_messages: [{id:'contact-only', status:'new', body:'Separate inbox'}],
    contact_admin_users: [{username:'anil', active:true,session_version:1}]
  };
  const quota = [];
  const client = {
    rpc: async (name, args) => {
      if(name === 'contact_take_quota') { quota.push(args); return {data:true,error:null}; }
      if(name === 'contact_admin_check_password') return {data:args.p_username==='anil' && args.p_password===TEST_PASSWORD,error:null};
      throw Error('unexpected RPC: '+name);
    },
    from(table) {
      assert.ok(Object.hasOwn(tables,table),table);
      let filter = [], operation = 'select', values, head=false;
      const match = row => filter.every(([key,val])=>row[key]===val);
      function result(single=false) {
        let rows=tables[table].filter(match);
        if(operation==='insert') {
          const row={id:ID,status:'new',...values};
          tables[table].push(row); rows=[row];
        } else if(operation==='update') {
          rows.forEach(row=>Object.assign(row,values));
        }
        return {data:head?null:single?(rows[0]??null):rows,count:rows.length,error:null};
      }
      return {
        insert(v){operation='insert';values=v;return this;},
        update(v){operation='update';values=v;return this;},
        select(_,opts){head=!!opts?.head;return this;},
        eq(key,val){filter.push([key,val]);return this;},
        order(){return this;},
        range(){return this;},
        single(){return Promise.resolve(result(true));},
        maybeSingle(){return Promise.resolve(result(true));},
        then(resolve,reject){return Promise.resolve(result()).then(resolve,reject);}
      };
    }
  };
  return {client,tables,quota};
}

async function handler(name, f) {
  let handle;
  const source=(await read(name+'/index.ts')).replace(/^import .*;\s*$/gm,'');
  runInNewContext(stripTypeScriptTypes(source), {
    Deno:{env:{get:k=>({SUPABASE_URL:'https://test.invalid',SUPABASE_SERVICE_ROLE_KEY:'mock-secret-only'})[k]},serve:fn=>{handle=fn;}},
    createClient:()=>f.client,getSupportReply:guide,TextEncoder,TextDecoder,Headers,Request,Response,URL,URLSearchParams,
    crypto,atob,btoa,AbortSignal,console
  },{filename:name+'/index.ts'});
  assert.equal(typeof handle,'function');
  return handle;
}
function request(path, {origin=ORIGIN,method='POST',body,token,admin=false}={}) {
  const headers={'Origin':origin,'Content-Type':'application/json'};
  if(admin)headers['X-Droply-Admin']='1';
  if(token)headers.Authorization='Bearer '+token;
  return new Request('https://test.invalid/'+path,{method,headers,...(body===undefined?{}:{body:JSON.stringify(body)})});
}
const question = {action:'chat',messages:[{role:'user',content:'My transfer is stuck'}]};
const ticket = {action:'ticket',name:'Synthetic Test',email:'example@example.invalid',summary:'Synthetic support issue, do not persist in production.',website:''};

test('guide covers troubleshooting, safety, and human handoff',()=>{
  assert.match(guide('My transfer is stuck'),/disk space/i);
  assert.match(guide('My friend is offline'),/online at the same time/i);
  assert.match(guide('Should I share my private key?'),/never share/i);
  assert.match(guide('I need a human'),/create support ticket/i);
  assert.match(guide('unrecognized_xyz'),/don't have a reliable/i);
});

test('chat rejects legacy and unexpected origins, accepts new origin, and does not write messages',async()=>{
  const f=fixture(), chat=await handler('droply-chat',f);
  for(const origin of [OLD,'https://evil.invalid'])assert.equal((await chat(request('chat',{origin,body:question}))).status,403);
  const preflight=await chat(request('chat',{method:'OPTIONS'}));
  assert.equal(preflight.status,204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'),ORIGIN);
  const reply=await chat(request('chat',{body:question}));
  assert.equal(reply.status,200);
  assert.match((await reply.json()).reply,/disk space/i);
  assert.equal(f.tables.support_tickets.length,0);
  assert.equal((await chat(request('chat',{body:{action:'chat',messages:[]}}))).status,400);
  assert.ok(f.quota.length>0);
});

test('explicit tickets are validated, stored separately and assigned a reference',async()=>{
  const f=fixture(), chat=await handler('droply-chat',f);
  assert.equal((await chat(request('chat',{body:{...ticket,email:'bad-email'}}))).status,422);
  assert.equal((await chat(request('chat',{body:{...ticket,website:'bot'}}))).status,200);
  assert.equal(f.tables.support_tickets.length,0);
  const res=await chat(request('chat',{body:ticket}));
  assert.equal(res.status,201);
  assert.equal((await res.json()).reference,ID.slice(0,8).toUpperCase());
  assert.equal(f.tables.support_tickets.length,1);
  assert.equal(f.tables.support_tickets[0].source,'droply-chat');
  assert.equal(f.tables.contact_messages.length,1);
});

test('admin rejects unauthenticated and forged tokens, and keeps support/contact inboxes separate',async()=>{
  const f=fixture(), chat=await handler('droply-chat',f), admin=await handler('contact-admin',f);
  assert.equal((await chat(request('chat',{body:ticket}))).status,201);
  const redirect=await admin(request('admin',{method:'GET'}));
  assert.equal(redirect.status,302);
  assert.equal(redirect.headers.get('Location'),ORIGIN+'/Droply/portal/contact-inbox.html');
  const get=(mode,token,origin=ORIGIN)=>admin(request('admin?mode='+mode,{method:'GET',admin:true,token,origin}));
  assert.equal((await get('tickets')).status,401);
  assert.equal((await get('messages','not.a.real.token')).status,401);
  assert.equal((await get('tickets',undefined,OLD)).status,403);
  const login=body=>admin(request('admin?mode=login',{admin:true,body}));
  assert.equal((await login({username:'anil',password:'incorrect'})).status,401);
  const authenticated=await login({username:'anil',password:TEST_PASSWORD});
  assert.equal(authenticated.status,200);
  const {token}=await authenticated.json();
  assert.equal((await get('whoami',token)).status,200);
  const tickets=await (await get('tickets',token)).json();
  const messages=await (await get('messages',token)).json();
  assert.equal(tickets.messages.length,1);
  assert.equal(tickets.messages[0].id,ID);
  assert.equal(messages.messages[0].id,'contact-only');
  const update=body=>admin(request('admin?mode=ticket-status',{admin:true,token,body}));
  assert.equal((await update({id:ID,status:'resolved'})).status,422);
  assert.equal((await update({id:ID,status:'read'})).status,200);
  assert.equal((await update({id:ID,status:'resolved',resolutionNote:'Mock resolution',resolved_by:'other'})).status,200);
  assert.equal(f.tables.support_tickets[0].resolved_by,'anil');
  assert.equal(f.tables.support_tickets[0].resolution_note,'Mock resolution');
  f.tables.contact_admin_users[0].active=false;
  assert.equal((await get('tickets',token)).status,401);
});
