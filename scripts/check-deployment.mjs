import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {SEED,ASSIGNMENT} from '../src/core.mjs';
const base=process.argv[2];if(!base?.startsWith('https://'))throw new Error('Укажите HTTPS-адрес учебного развёртывания.');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function session(){
  const first=await fetch(`${base}/api/state`);assert.equal(first.status,200);const cookie=first.headers.get('set-cookie')?.split(';')[0];assert.ok(cookie);
  const initial=await first.json();assert.deepEqual(initial.deals,SEED);assert.equal(initial.config.storage,'Supabase PostgreSQL');assert.equal(initial.config.hasKey,true);
  async function api(route,body){const r=await fetch(`${base}/api/${route}`,{method:body===undefined?'GET':'POST',headers:{Cookie:cookie,Origin:base,...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});const d=await r.json();if(!r.ok)throw new Error(`${route}: ${r.status}: ${d.error}`);return d;}
  async function wait(id){const end=Date.now()+140000;while(Date.now()<end){const state=await api('state'),r=state.runs.find(r=>r.id===id);if(r&&!['running','scheduled'].includes(r.status))return {run:r,state};await sleep(1500);}throw new Error('Время ожидания облачного запуска истекло');}
  return {api,wait};
}
const report={base,checkedAt:new Date().toISOString(),model:'gpt-6-luna',cases:{}};
const scheduled=await session(),normal=await session();
const when=Date.now()+60000;
const schedule=await scheduled.api('runs',{mode:'openai',profile:'luna-xhigh',instruction:ASSIGNMENT,limit:10,scheduledAt:when});
console.log('Расписание назначено на минуту вперёд.');
for(const kind of ['confirmed','rejected','limit']){
  await normal.api('reset',{});const started=await normal.api('runs',{mode:'openai',profile:'luna-xhigh',instruction:ASSIGNMENT,limit:kind==='limit'?1:10});
  let {run,state}=await normal.wait(started.id);
  assert.deepEqual(state.deals,SEED);
  if(kind==='limit'){assert.equal(run.status,'limit');assert.equal(run.calls,1);}
  else{assert.equal(run.status,'awaiting_confirmation');run=await normal.api('decide',{id:run.id,approved:kind==='confirmed',planHash:run.plan.hash});state=await normal.api('state');
    assert.equal(run.status,kind==='confirmed'?'completed':'rejected');
    if(kind==='confirmed'){assert.equal(run.verification.ok,true);assert.equal(run.verification.all_deals_checked,5);assert.deepEqual(state.deals.filter(d=>d.priority==='Высокий').map(d=>d.id),[1,2,5]);}
    else assert.deepEqual(state.deals,SEED);
  }
  report.cases[kind]={id:run.id,status:run.status,calls:run.calls,tokens:run.tokens,verified:kind==='confirmed'?run.verification.ok:true};console.log(`${kind}: OK`);
}
const {run,state}=await scheduled.wait(schedule.id);assert.equal(run.status,'awaiting_confirmation');assert.deepEqual(state.deals,SEED);
const startedAt=Date.parse(run.logs.find(l=>l.tool==='model_request').at);assert.ok(startedAt>=when);assert.ok(startedAt-when<20000);
report.cases.scheduled={id:run.id,status:run.status,calls:run.calls,tokens:run.tokens,scheduledAt:when,startedAt,delayMs:startedAt-when,verified:true};
await scheduled.api('decide',{id:run.id,approved:false,planHash:run.plan.hash});
const blocked=await fetch(`${base}/api/reset`,{method:'POST',headers:{Origin:'https://unrelated.example','Content-Type':'application/json'},body:'{}'});assert.equal(blocked.status,403);report.crossOriginBlocked=true;
await fs.writeFile('docs/submission-cloud-check.json',JSON.stringify(report,null,2));console.log('Все четыре сценария на Vercel пройдены; Origin-защита работает.');
