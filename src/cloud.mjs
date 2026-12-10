import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { CRM, openAIResponder } from './core.mjs';

export class SupabaseBackend {
  constructor({url,publishableKey,token,fetcher=fetch}) {
    if(!url||!publishableKey||!token)throw new Error('Не настроено серверное хранилище CRM.');
    this.url=url;this.key=publishableKey;this.token=token;this.fetcher=fetcher;
  }
  async call(action,args={}) {
    const r=await this.fetcher(`${this.url}/rest/v1/rpc/crm_backend`,{method:'POST',headers:{apikey:this.key,'Content-Type':'application/json'},body:JSON.stringify({p_action:action,p_token:this.token,...args}),signal:AbortSignal.timeout(15000)});
    if(!r.ok){const e=new Error('Хранилище CRM временно недоступно. Повторите позже.');e.status=503;throw e;}
    return r.json();
  }
  read(id){return this.call('read',{p_workspace:id});}
  acquire(id,lease){return this.call('lock',{p_workspace:id,p_lease:lease});}
  write(id,lease,snapshot,pendingAt,release=true){return this.call(release?'commit':'checkpoint',{p_workspace:id,p_lease:lease,p_state:snapshot,p_pending_at:pendingAt});}
  release(id,lease){return this.call('release',{p_workspace:id,p_lease:lease});}
  due(){return this.call('due');}
  reserve(){return this.call('reserve_model_call');}
}

export class CloudCRM {
  constructor({backend,responder,hasKey=true,now=()=>Date.now()}) {
    this.backend=backend;this.responder=responder;this.hasKey=hasKey;this.now=now;
  }
  instance(snapshot){const crm=new CRM({hasKey:this.hasKey,responder:this.responder,now:this.now});if(snapshot)crm.importSnapshot(snapshot);return crm;}
  nextDue(crm){const times=crm.runs().filter(r=>['running','scheduled'].includes(r.status)).map(r=>r.status==='scheduled'?r.scheduledAt:this.now());return times.length?new Date(Math.min(...times)).toISOString():null;}
  async withWorkspace(id,operation) {
    const lease=randomUUID(),locked=await this.backend.acquire(id,lease);
    if(!locked||locked.busy){const e=new Error('Агент ещё работает. Дождитесь ответа и повторите действие.');e.status=409;throw e;}
    const crm=this.instance(locked.snapshot);
    try {
      const result=await operation(crm,{checkpoint:()=>this.backend.write(id,lease,crm.exportSnapshot(),this.nextDue(crm),false)});
      const snapshot=crm.exportSnapshot();
      await this.backend.write(id,lease,snapshot,this.nextDue(crm));
      // Independent PostgreSQL read after the storage transaction, not just the in-memory SQLite check.
      const saved=await this.backend.read(id);
      if(!saved||!isDeepStrictEqual(saved.snapshot.deals,snapshot.deals))throw new Error('Повторное чтение Supabase не подтвердило сохранение сделок.');
      return result;
    }catch(e){await this.backend.release(id,lease).catch(()=>{});throw e;}finally{crm.close();}
  }
  async state(id) {
    let saved=await this.backend.read(id);
    if(!saved?.snapshot){await this.withWorkspace(id,()=>null);saved=await this.backend.read(id);}
    const crm=this.instance(saved.snapshot);
    try {const state=crm.state();state.config.storage='Supabase PostgreSQL';state.config.isolatedWorkspace=true;return state;}finally{crm.close();}
  }
  async process(id,runId=null) {
    try {
      return await this.withWorkspace(id,async(crm,{checkpoint})=>{
        const run=runId?crm.run(runId):crm.runs().reverse().find(r=>r.status==='running'||r.status==='scheduled'&&r.scheduledAt<=this.now());
        if(!run||!['running','scheduled'].includes(run.status)||run.scheduledAt>this.now())return false;
        if(run.cloudStartedAt){run.status='error';run.report='Обработка прервалась на сервере. Изменения не выполнялись. Создайте новый запрос.';crm.save(run);return false;}
        run.cloudStartedAt=new Date(this.now()).toISOString();crm.save(run);await checkpoint();
        await crm.analyze(run.id);return true;
      });
    }catch(e){if(e.status===409)return false;throw e;}
  }
  async tick(){const ids=await this.backend.due();const results=await Promise.all(ids.map(id=>this.process(id)));return {started:results.filter(Boolean).length};}
}

export function productionService(env=process.env) {
  const backend=new SupabaseBackend({url:env.SUPABASE_URL,publishableKey:env.SUPABASE_PUBLISHABLE_KEY,token:env.CRM_BACKEND_TOKEN});
  const provider=openAIResponder({apiKey:env.OPENAI_API_KEY});
  const responder=async args=>{await backend.reserve();return provider(args);};
  return new CloudCRM({backend,responder,hasKey:Boolean(env.OPENAI_API_KEY)});
}
