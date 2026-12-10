import http from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CRM, openAIResponder } from './core.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
await mkdir(path.join(root,'data'), { recursive: true });
const port = Number(process.env.PORT || 3012);
const profile = process.env.OPENAI_PROFILE || (process.env.OPENAI_MODEL === 'gpt-6.1-terra' ? 'terra-medium' : 'luna-xhigh');
const apiKey = process.env.OPENAI_API_KEY?.trim() || '';
const crm = new CRM({ filename: path.join(root,'data','crm.sqlite'), responder: openAIResponder({ apiKey }), profile, hasKey: Boolean(apiKey) });
const types = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.woff2':'font/woff2', '.svg':'image/svg+xml' };
const server = http.createServer(async (req,res) => {
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self'; script-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.setHeader('Cache-Control','no-store');
  const send = (status,value) => { res.writeHead(status, {'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify(value)); };
  try {
    const allowedHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    if (!allowedHosts.includes(req.headers.host)) return send(403,{error:'Недопустимый адрес сервера.'});
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (url.pathname === '/api/state' && req.method === 'GET') return send(200,crm.state());
    if (url.pathname === '/api/report' && req.method === 'GET') {
      const run = crm.run(url.searchParams.get('id'));
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Content-Disposition':`attachment; filename="run-${run.id}.json"`});
      return res.end(JSON.stringify(run,null,2));
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      if (req.headers.origin && !allowedHosts.map(h=>`http://${h}`).includes(req.headers.origin)) return send(403,{error:'Запрос с другого сайта запрещён.'});
      if (req.headers['sec-fetch-site'] === 'cross-site') return send(403,{error:'Запрос с другого сайта запрещён.'});
      if (!req.headers['content-type']?.startsWith('application/json')) return send(415,{error:'Ожидается JSON.'});
      let raw='';
      for await (const chunk of req) { raw+=chunk; if(Buffer.byteLength(raw)>16384) return send(413,{error:'Слишком большой запрос.'}); }
      const body = JSON.parse(raw || '{}');
      if (url.pathname === '/api/reset') return send(200,{deals:crm.reset()});
      if (url.pathname === '/api/settings') return send(200,{profile:crm.setProfile(body.profile)});
      if (url.pathname === '/api/chats') return send(201,crm.newChat());
      if (url.pathname === '/api/chats/select') return send(200,crm.selectChat(body.id));
      if (url.pathname === '/api/messages') {
        if(typeof body.instruction!=='string'||!body.instruction.trim())throw new Error('Напишите сообщение агенту.');
        const run=crm.create({...body,mode:'openai',scope:'chat',conversationId:body.conversationId||crm.activeChatId()});
        if(!run.scheduledAt)void crm.analyze(run.id);
        return send(201,{id:run.id});
      }
      if (url.pathname === '/api/runs') {
        const run=crm.create({...body,scope:'lesson',conversationId:null});
        if (!run.scheduledAt) void crm.analyze(run.id);
        return send(201,{id:run.id});
      }
      if (url.pathname === '/api/decide') return send(200,crm.decide(body.id,body));
      if (url.pathname === '/api/cancel') return send(200,crm.cancel(body.id));
      return send(404,{error:'Метод не найден.'});
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405,{error:'Метод не поддерживается.'});
    const publicRoot=path.join(root,'public');
    const filename=path.resolve(publicRoot, `.${decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)}`);
    if (!filename.startsWith(publicRoot+path.sep)) return send(403,{error:'Доступ запрещён.'});
    const bytes=await readFile(filename);
    res.writeHead(200,{'Content-Type':types[path.extname(filename)] || 'application/octet-stream'}); res.end(req.method === 'HEAD' ? undefined : bytes);
  } catch(e) { send(e.code === 'ENOENT' ? 404 : 400,{error: e.code === 'ENOENT' ? 'Файл не найден.' : e.message}); }
});
const timer=setInterval(()=>{void crm.tick().catch(()=>{});},1000);
server.listen(port,'127.0.0.1',()=>console.log(`Мини-CRM: http://127.0.0.1:${port}\nOpenAI: ${apiKey ? 'ключ подключён' : 'ключ пока не подключён; доступна демонстрация'}`));
function stop(){clearInterval(timer);server.close(()=>{crm.close();process.exit(0);});}
process.on('SIGINT',stop);process.on('SIGTERM',stop);
