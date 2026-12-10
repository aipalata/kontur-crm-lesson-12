import { randomUUID } from 'node:crypto';
import { waitUntil } from '@vercel/functions';
import { productionService } from '../src/cloud.mjs';

export const config={maxDuration:180};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export default async function handler(req,res) {
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
  const send=(status,value)=>res.status(status).json(value);
  try {
    const url=new URL(req.url,`https://${req.headers.host}`),route=(url.searchParams.get('route')||url.pathname).split('/').filter(Boolean).at(-1);
    const service=productionService();
    // This idempotent public trigger can only process already-authorized, due jobs.
    if(route==='cron'&&req.method==='POST')return send(200,await service.tick());
    const cookies=Object.fromEntries((req.headers.cookie||'').split(';').map(s=>s.trim().split('=')));
    const id=uuid.test(cookies.kontur_workspace||'')?cookies.kontur_workspace:randomUUID();
    if(id!==cookies.kontur_workspace)res.setHeader('Set-Cookie',`kontur_workspace=${id}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=604800`);
    if(req.method==='GET'&&route==='state')return send(200,await service.state(id));
    if(req.method==='GET'&&route==='report'){
      const state=await service.state(id),run=state.runs.find(r=>r.id===url.searchParams.get('id'));
      if(!run)return send(404,{error:'Запуск не найден.'});
      res.setHeader('Content-Disposition',`attachment; filename="run-${run.id}.json"`);return send(200,run);
    }
    if(req.method!=='POST')return send(405,{error:'Метод не поддерживается.'});
    if(req.headers['sec-fetch-site']==='cross-site'||req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Запрос с другого сайта запрещён.'});
    if(!req.headers['content-type']?.startsWith('application/json'))return send(415,{error:'Ожидается JSON.'});
    let body=req.body;
    if(typeof body==='string')body=JSON.parse(body);
    if(!body){let raw='';for await(const chunk of req){raw+=chunk;if(Buffer.byteLength(raw)>16384)return send(413,{error:'Слишком большой запрос.'});}body=JSON.parse(raw||'{}');}
    if(Buffer.byteLength(JSON.stringify(body))>16384)return send(413,{error:'Слишком большой запрос.'});
    if(route==='messages'&&(typeof body.instruction!=='string'||!body.instruction.trim()))return send(400,{error:'Напишите сообщение агенту.'});
    let created;
    const result=await service.withWorkspace(id,crm=>{
      if(route==='reset')return {deals:crm.reset()};
      if(route==='settings')return {profile:crm.setProfile(body.profile)};
      if(route==='chats')return crm.newChat();
      if(route==='select')return crm.selectChat(body.id);
      if(route==='messages'||route==='runs'){
        const r=crm.create({...body,...(route==='messages'?{mode:'openai',scope:'chat',conversationId:body.conversationId||crm.activeChatId()}:{scope:'lesson',conversationId:null})});
        if(!r.scheduledAt)created=r.id;return {id:r.id};
      }
      if(route==='decide')return crm.decide(body.id,body);
      if(route==='cancel')return crm.cancel(body.id);
      const e=new Error('Метод не найден.');e.status=404;throw e;
    });
    if(created)waitUntil(service.process(id,created).catch(()=>console.error('CRM background job failed')));
    return send(created?201:200,result);
  }catch(e){return send(e.status||400,{error:e.message||'Не удалось выполнить запрос.'});}
}
