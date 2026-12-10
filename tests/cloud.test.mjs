import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { CloudCRM } from '../src/cloud.mjs';
import { demoResponder, SEED } from '../src/core.mjs';
// PostgreSQL JSONB changes object-key order during a real round trip.
const jsonb=v=>Array.isArray(v)?v.map(jsonb):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,jsonb(v[k])])):v;
const copy=v=>jsonb(structuredClone(v));
class MemoryBackend {
  constructor(){this.rows=new Map();}
  async read(id){const r=this.rows.get(id);return r?{snapshot:copy(r.snapshot)}:null;}
  async acquire(id,lease){const r=this.rows.get(id)||{snapshot:null};if(r.lease)return {busy:true};r.lease=lease;this.rows.set(id,r);return {snapshot:copy(r.snapshot)};}
  async write(id,lease,snapshot,pendingAt,release=true){const r=this.rows.get(id);assert.equal(r.lease,lease);r.snapshot=copy(snapshot);r.pendingAt=pendingAt;if(release)r.lease=null;return {saved:true};}
  async release(id,lease){const r=this.rows.get(id);if(r?.lease===lease)r.lease=null;}
  async due(){return [...this.rows].filter(([,r])=>r.pendingAt&&Date.parse(r.pendingAt)<=this.now()&&!r.lease).map(([id])=>id);}
}
test('Облако: изоляция браузеров, сохранение плана между процессами и отдельное чтение после подтверждения',async()=>{
  const backend=new MemoryBackend(),a=randomUUID(),b=randomUUID();
  let service=new CloudCRM({backend,responder:demoResponder});
  await service.state(a);await service.state(b);
  const run=await service.withWorkspace(a,crm=>crm.create({mode:'demo'}));await service.process(a,run.id);
  service=new CloudCRM({backend,responder:demoResponder});
  const state=await service.state(a),plan=state.runs[0].plan;
  const saved=await service.withWorkspace(a,crm=>crm.decide(run.id,{approved:true,planHash:plan.hash}));
  assert.equal(saved.verification.ok,true);assert.equal(saved.verification.all_deals_checked,5);
  assert.deepEqual((await service.state(b)).deals,SEED);
  assert.deepEqual((await service.state(a)).deals.filter(d=>d.priority==='Высокий').map(d=>d.id),[1,2,5]);
});
test('Облако: фоновая работа видна при опросе; второй исполнитель не запускает модель повторно',async()=>{
  const backend=new MemoryBackend(),id=randomUUID();let start,release,calls=0;
  const started=new Promise(r=>start=r),gate=new Promise(r=>release=r);
  const service=new CloudCRM({backend,responder:async()=>{calls++;start();await gate;return {output:[{type:'function_call',name:'list_deals',call_id:'read',arguments:'{}'}]};}});
  await service.state(id);const run=await service.withWorkspace(id,crm=>crm.create({limit:1}));
  const job=service.process(id,run.id);await started;
  assert.equal((await service.state(id)).runs[0].status,'running');
  assert.equal(await service.process(id,run.id),false);assert.equal(calls,1);
  release();await job;assert.equal((await service.state(id)).runs[0].status,'limit');
});
test('Облако: расписание запускается только по времени и один раз без участия браузера',async()=>{
  let now=Date.now();const backend=new MemoryBackend();backend.now=()=>now;
  const service=new CloudCRM({backend,responder:demoResponder,now:()=>now}),id=randomUUID();await service.state(id);
  await service.withWorkspace(id,crm=>crm.create({mode:'demo',scheduledAt:now+60000}));
  assert.equal((await service.tick()).started,0);now+=60000;
  assert.equal((await service.tick()).started,1);assert.equal((await service.tick()).started,0);
  const state=await service.state(id);assert.equal(state.runs[0].status,'awaiting_confirmation');assert.deepEqual(state.deals,SEED);
});
test('Облако: прерванный исполнитель завершается ошибкой без автоматического повторного обращения к модели',async()=>{
  const backend=new MemoryBackend(),id=randomUUID();let calls=0;
  const service=new CloudCRM({backend,responder:async()=>{calls++;throw new Error('Не должен вызываться');}});await service.state(id);
  const run=await service.withWorkspace(id,crm=>{const r=crm.create({});r.cloudStartedAt=new Date().toISOString();crm.save(r);return r;});
  assert.equal(await service.process(id,run.id),false);assert.equal(calls,0);assert.equal((await service.state(id)).runs[0].status,'error');
});
