import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CRM, SEED, expectedChanges, validatePlan, validateUpdates, demoResponder, openAIResponder } from '../src/core.mjs';

const fixture = options => new CRM({responder:demoResponder,hasKey:true,...options});
async function plan(crm,options={}) { const r=crm.create({mode:'demo',...options});await crm.analyze(r.id);return crm.run(r.id); }
test('Подтверждение: только Альфа, Бета, Эпсилон; отдельное повторное чтение',async()=>{
  const crm=fixture();try {
    const run=await plan(crm);
    assert.equal(run.status,'awaiting_confirmation');
    assert.deepEqual(crm.deals(),SEED);
    assert.deepEqual(run.plan.changes.map(c=>c.id),[1,2,5]);
    const result=crm.decide(run.id,{approved:true,planHash:run.plan.hash});
    assert.equal(result.status,'completed');assert.equal(result.verification.all_deals_checked,5);
    const deals=crm.deals();assert.equal(deals[0].next_step,'Позвонить клиенту');
    assert.deepEqual(deals[2],SEED[2]);assert.deepEqual(deals[3],SEED[3]);
    assert.equal(deals[1].priority,'Высокий');assert.equal(deals[4].next_step,'Связаться с клиентом');
    assert.deepEqual(result.logs.slice(-3).map(l=>l.tool),['approve_plan','apply_changes','verify_changes']);
    // Потерянный HTTP-ответ / повторное нажатие не порождает вторую запись.
    assert.equal(crm.decide(run.id,{approved:true,planHash:run.plan.hash}).logs.length,result.logs.length);
  }finally{crm.close();}
});
test('Отказ: все пять сделок без изменений',async()=>{
  const crm=fixture();try{const r=await plan(crm);const out=crm.decide(r.id,{approved:false,planHash:r.plan.hash});assert.equal(out.status,'rejected');assert.deepEqual(crm.deals(),SEED);assert.throws(()=>crm.decide(r.id,{approved:true,planHash:r.plan.hash}));}finally{crm.close();}
});
test('Расписание: сервер начинает анализ только в назначенное время и один раз',async()=>{
  let now=Date.now();const crm=fixture({now:()=>now});try{
    const r=crm.create({mode:'demo',scheduledAt:now+60000});await crm.tick();assert.equal(crm.run(r.id).status,'scheduled');
    now+=60001;await Promise.all([crm.tick(),crm.tick()]);const out=crm.run(r.id);
    assert.equal(out.status,'awaiting_confirmation');assert.equal(out.calls,2);assert.deepEqual(crm.deals(),SEED);
    await crm.tick();assert.equal(crm.run(r.id).calls,2);
  }finally{crm.close();}
});
test('Маленький лимит: одно обращение, чтение сделок, остановка без записи',async()=>{
  const crm=fixture();try{const r=await plan(crm,{limit:1});assert.equal(r.status,'limit');assert.equal(r.calls,1);assert.equal(r.plan,null);assert.match(r.report,/Осталось/);assert.deepEqual(crm.deals(),SEED);}finally{crm.close();}
});
test('Защита запрещённых сделок, полей, значений и пропущенных записей',()=>{
  const changes=expectedChanges(SEED);
  assert.throws(()=>validatePlan(SEED,[...changes,{id:4,priority:'Высокий',next_step:'Связаться с клиентом',reason:'closed'}]));
  assert.throws(()=>validatePlan(SEED,changes.map(c=>({...c,status:'Закрыта'}))));
  assert.throws(()=>validatePlan(SEED,changes.map(c=>({...c,next_step:'Удалить'}))));
  assert.throws(()=>validatePlan(SEED,changes.slice(0,1)));
  assert.throws(()=>validatePlan(SEED,[changes[0],changes[0],changes[2]]));
});
test('Несогласованный хеш и подмена сохранённого плана отклоняются',async()=>{
  const crm=fixture();try{
    const r=await plan(crm);assert.throws(()=>crm.decide(r.id,{approved:true,planHash:'wrong'}));assert.deepEqual(crm.deals(),SEED);
    r.plan.changes[0].reason='tampered';crm.save(r);
    const result=crm.decide(r.id,{approved:true,planHash:r.plan.hash});assert.equal(result.status,'error');assert.deepEqual(crm.deals(),SEED);
  }finally{crm.close();}
});
test('Устаревший план не затирает более свежие данные',async()=>{
  const crm=fixture();try{
    const r=await plan(crm);crm.db.prepare('UPDATE deals SET days=11 WHERE id=1').run();
    const result=crm.decide(r.id,{approved:true,planHash:r.plan.hash});assert.equal(result.status,'error');assert.match(result.report,/устарел/);assert.equal(crm.deals()[0].days,11);assert.equal(crm.deals()[0].priority,'Обычный');
  }finally{crm.close();}
});
test('Сброс отменяет старые планы и расписания, сохраняет историю',async()=>{
  const crm=fixture();try{const r=await plan(crm);const s=crm.create({mode:'demo',scheduledAt:Date.now()+60000});crm.reset();assert.equal(crm.run(r.id).status,'cancelled');assert.equal(crm.run(s.id).status,'cancelled');assert.throws(()=>crm.decide(r.id,{approved:true,planHash:r.plan.hash}));assert.deepEqual(crm.deals(),SEED);}finally{crm.close();}
});
test('Ошибка инструмента останавливает модель без повторов и записи',async()=>{
  let count=0;const crm=fixture({responder:async()=>{count++;return {output:[{type:'function_call',name:'update_deal',arguments:'{}',call_id:'1'}]};}});
  try{const r=crm.create({mode:'openai'});await crm.analyze(r.id);assert.equal(crm.run(r.id).status,'error');assert.equal(count,1);assert.deepEqual(crm.deals(),SEED);}finally{crm.close();}
});
test('Модель не может подготовить план до чтения инструментом',async()=>{
  const crm=fixture({responder:async()=>({output:[{type:'function_call',name:'prepare_changes',arguments:JSON.stringify({changes:expectedChanges(SEED)}),call_id:'1'}]})});
  try{const r=crm.create({mode:'openai'});await crm.analyze(r.id);assert.equal(crm.run(r.id).status,'error');assert.deepEqual(crm.deals(),SEED);}finally{crm.close();}
});
test('Ошибка проверки внутри транзакции откатывает запись',async()=>{
  const crm=fixture();try{
    const r=await plan(crm);crm.verify=()=>{throw new Error('test failure');};
    const result=crm.decide(r.id,{approved:true,planHash:r.plan.hash});assert.equal(result.status,'error');assert.deepEqual(crm.deals(),SEED);assert.equal(result.verification,null);
  }finally{crm.close();}
});
test('SQLite сохраняет сделки, планы, журнал и расписание после перезапуска',async()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'crm-test-'));const filename=path.join(dir,'crm.sqlite');let crm=fixture({filename});
  try{
    const r=await plan(crm);const s=crm.create({mode:'demo',scheduledAt:Date.now()+60000});crm.close();crm=fixture({filename});
    assert.equal(crm.run(r.id).status,'awaiting_confirmation');assert.equal(crm.run(s.id).status,'scheduled');assert.deepEqual(crm.deals(),SEED);
    assert.equal(crm.decide(r.id,{approved:true,planHash:r.plan.hash}).status,'completed');
  }finally{crm.close();rmSync(dir,{recursive:true,force:true});}
});
test('Параллельное подтверждение двух планов: второй устарел',async()=>{
  const crm=fixture();try{const a=await plan(crm),b=await plan(crm);assert.equal(crm.decide(a.id,{approved:true,planHash:a.plan.hash}).status,'completed');assert.equal(crm.decide(b.id,{approved:true,planHash:b.plan.hash}).status,'error');}finally{crm.close();}
});
test('Выбранная модель сохраняется, а уже созданный запуск использует свой профиль',async()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'crm-profile-'));const filename=path.join(dir,'crm.sqlite');const received=[];
  const responder=async args=>{received.push([args.model,args.reasoningEffort]);return demoResponder(args);};
  let crm=fixture({filename,responder});
  try{
    assert.equal(crm.state().config.profile,'luna-xhigh');
    const r=crm.create({mode:'openai'});
    crm.setProfile('terra-medium');
    await crm.analyze(r.id);
    assert.equal(crm.run(r.id).status,'awaiting_confirmation');
    assert.deepEqual(received,[['gpt-6-luna','xhigh'],['gpt-6-luna','xhigh']]);
    assert.throws(()=>crm.setProfile('unknown'));
    crm.close();crm=fixture({filename,responder});
    assert.equal(crm.state().config.profile,'terra-medium');
    const next=crm.create({mode:'openai'});assert.equal(next.model,'gpt-6.1-terra');assert.equal(next.reasoningEffort,'medium');
  }finally{crm.close();rmSync(dir,{recursive:true,force:true});}
});
test('OpenAI получает Luna xhigh и сохраняемый контекст рассуждения',async()=>{
  const original=globalThis.fetch;let payload;
  globalThis.fetch=async (url,options)=>{payload=JSON.parse(options.body);return {ok:true,json:async()=>({status:'completed',output:[]})};};
  try{
    await openAIResponder({apiKey:'test-only-placeholder'})({input:[{role:'user',content:'Проверь сделки'}],model:'gpt-6-luna',reasoningEffort:'xhigh'});
    assert.equal(payload.model,'gpt-6-luna');assert.equal(payload.reasoning.effort,'xhigh');assert.equal(payload.store,false);assert.deepEqual(payload.include,['reasoning.encrypted_content']);
  }finally{globalThis.fetch=original;}
});
test('Информационный вопрос получает текстовый ответ без плана, согласования и записи',async()=>{
  const responder=async({input})=>{
    const read=input.find(i=>i.type==='function_call_output');
    const count=read?JSON.parse(read.output).count:null;
    return {output:[{type:'function_call',name:read?'answer_question':'list_deals',arguments:JSON.stringify(read?{answer:`Вижу ${count} сделок: 4 открытые и 1 закрытую.`}:{}),call_id:read?'answer':'read'}]};
  };
  const crm=fixture({responder});try{
    const r=crm.create({mode:'openai',instruction:'сколько сделок ты видишь'});await crm.analyze(r.id);const out=crm.run(r.id);
    assert.equal(out.status,'completed');assert.match(out.answer,/5 сделок/);assert.equal(out.plan,null);assert.equal(out.verification,null);
    assert.deepEqual(crm.deals(),SEED);assert.deepEqual(out.logs.filter(l=>l.tool!=='model_request').map(l=>l.tool),['list_deals','answer_question']);
    assert.throws(()=>crm.decide(out.id,{approved:true}));
  }finally{crm.close();}
});
test('Текстовый ответ по сделкам требует предварительного чтения инструментом',async()=>{
  const crm=fixture({responder:async()=>({output:[{type:'function_call',name:'answer_question',arguments:JSON.stringify({answer:'Вижу 5 сделок.'}),call_id:'1'}]})});
  try{const r=crm.create({mode:'openai',instruction:'Сколько сделок?'});await crm.analyze(r.id);const out=crm.run(r.id);assert.equal(out.status,'error');assert.equal(out.answer,null);assert.deepEqual(crm.deals(),SEED);}finally{crm.close();}
});
test('Диалог сохраняет контекст после перезапуска и не передаёт его в другой диалог',async()=>{
  const dir=mkdtempSync(path.join(tmpdir(),'crm-chat-')),filename=path.join(dir,'crm.sqlite');
  const responder=async({input})=>({output:[{type:'function_call',name:input.some(i=>i.type==='function_call_output')?'answer_question':'list_deals',arguments:JSON.stringify(input.some(i=>i.type==='function_call_output')?{answer:'У Беты не указан следующий шаг.'}:{}),call_id:'1'}]});
  let crm=fixture({filename,responder});
  try{
    const id=crm.activeChatId(),first=crm.create({scope:'chat',conversationId:id,mode:'openai',instruction:'Расскажи о Бете'});await crm.analyze(first.id);
    crm.close();crm=fixture({filename,responder});assert.equal(crm.activeChatId(),id);
    const followup=crm.create({scope:'chat',conversationId:id,mode:'openai',instruction:'А какой у неё приоритет?'});
    assert.deepEqual(followup.context.map(m=>m.role),['user','assistant']);assert.match(followup.context[1].content,/Беты/);
    await crm.analyze(followup.id);const other=crm.newChat();
    const independent=crm.create({scope:'chat',conversationId:other.id,mode:'openai',instruction:'Сколько сделок?'});assert.deepEqual(independent.context,[]);
    assert.throws(()=>crm.create({scope:'chat',conversationId:other.id,mode:'openai',instruction:'Повтор'}));
  }finally{crm.close();rmSync(dir,{recursive:true,force:true});}
});
test('В чате можно предложить правку одной сделки и применить только её после подтверждения',async()=>{
  const changes=[{id:2,priority:null,next_step:'Отправить счёт завтра',reason:'Поручение пользователя'}];
  const responder=async({input})=>({output:[{type:'function_call',name:input.some(i=>i.type==='function_call_output')?'prepare_updates':'list_deals',arguments:JSON.stringify(input.some(i=>i.type==='function_call_output')?{changes}:{}),call_id:'1'}]});
  const crm=fixture({responder});try{
    const r=crm.create({scope:'chat',conversationId:crm.activeChatId(),mode:'openai',instruction:'У Беты следующий шаг — отправить счёт завтра'});await crm.analyze(r.id);const out=crm.run(r.id);
    assert.equal(out.status,'awaiting_confirmation');assert.equal(out.plan.kind,'updates');assert.deepEqual(crm.deals(),SEED);
    assert.equal(crm.decide(r.id,{approved:true,planHash:out.plan.hash}).status,'completed');
    const expected=structuredClone(SEED);expected[1].next_step='Отправить счёт завтра';assert.deepEqual(crm.deals(),expected);
  }finally{crm.close();}
});
test('Свободные правки защищают закрытые сделки, остальные поля и режим учебных проверок',async()=>{
  assert.throws(()=>validateUpdates(SEED,[{id:4,priority:'Высокий',next_step:null,reason:'x'}]));
  assert.throws(()=>validateUpdates(SEED,[{id:2,priority:null,next_step:'Шаг',reason:'x',status:'Закрыта'}]));
  assert.throws(()=>validateUpdates(SEED,[{id:2,priority:'Неизвестный',next_step:null,reason:'x'}]));
  const crm=fixture({responder:async({input})=>({output:[{type:'function_call',name:input.some(i=>i.type==='function_call_output')?'prepare_updates':'list_deals',arguments:JSON.stringify(input.some(i=>i.type==='function_call_output')?{changes:[{id:2,priority:null,next_step:'Счёт',reason:'x'}]}:{}),call_id:'1'}]})});
  try{const r=crm.create({mode:'openai'});await crm.analyze(r.id);assert.equal(crm.run(r.id).status,'error');assert.deepEqual(crm.deals(),SEED);}finally{crm.close();}
});
