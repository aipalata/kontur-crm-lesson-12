import { mountChat } from './chat.js';
let chat;
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const paths = {
  grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  history:'M3 11a9 9 0 1 1 2.5 7 M3 4v7h7 M12 7v5l3 2',
  shield:'M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6z M8 12l3 3 5-6',
  lock:'M6 10h12v10H6z M8 10V7a4 4 0 0 1 8 0v3 M12 14v2',
  settings:'M9 3h6l1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  refresh:'M20 7v5h-5 M4 17v-5h5 M6 6a8 8 0 0 1 14 6 M18 18a8 8 0 0 1-14-6',
  sparkles:'m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z M20 2v4 M18 4h4',
  clock:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 7v5l3 2',
  info:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 11v6 M12 7v.1',
  flask:'M9 3h6 M10 3v6L4 19c-.5 1 .5 2 2 2h12c1.5 0 2.5-1 2-2L14 9V3 M7 14h10',
  layers:'m12 3 10 5-10 5L2 8z M2 12l10 5 10-5 M2 16l10 5 10-5',
  check:'m5 12 4 4L19 6',
  search:'M18 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0 M15 15l6 6',
  edit:'m4 16 12-12 4 4L8 20H4z M14 6l4 4',
  gauge:'M4 19a10 10 0 1 1 16 0 M12 13l5-6 M8 20h8',
  alert:'m12 3 10 18H2z M12 9v5 M12 17v.1',
  briefcase:'M3 7h18v14H3z M8 7V3h8v4 M3 12h18 M10 12v3h4v-3',
  circle:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
  list:'M9 5h12 M9 12h12 M9 19h12 M3 5h.1 M3 12h.1 M3 19h.1',
};
const icon = name => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name] || paths.circle}"/></svg>`;
function renderIcons(root = document) { root.querySelectorAll('[data-icon]').forEach(n => n.innerHTML=icon(n.dataset.icon)); }
renderIcons();
const escape = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const labels = { running:'Выполняется',scheduled:'Ожидает запуска',awaiting_confirmation:'Ожидает подтверждения',completed:'Завершён',rejected:'Отклонён',limit:'Остановлен по лимиту',error:'Ошибка',cancelled:'Отменён' };
const date = value => new Intl.DateTimeFormat('ru-RU',{day:'2-digit',month:'short',hour:'2-digit',minute:'2-digit'}).format(new Date(value));
const time = value => new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit',second:'2-digit'}).format(new Date(value));
const badge = run => `<span class="run-badge ${run.status}">${icon(run.status==='completed'?'check':run.status==='error'||run.status==='limit'?'alert':'clock')}${labels[run.status]}</span>`;
const emptyRunHTML=$('#run-panel').innerHTML;
let state, selectedId, filter='all', view='workspace', mode='demo', limit=10, initialized=false, busy=false, lastRunSignature='', toastTimer;
let lastAnnounced='';
const pending = run => ['running','awaiting_confirmation','scheduled'].includes(run.status);
function toast(message,error=false) { const el=$('#toast');el.textContent=message;el.classList.toggle('error',error);el.hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.hidden=true,5500); }
async function api(url,body) {
  const res=await fetch(url,body === undefined ? {} : { method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body) });
  const data=await res.json(); if (!res.ok) throw new Error(data.error||'Ошибка сервера'); return data;
}
async function action(callback) {
  if(busy)return;busy=true;updateButtons();
  try { await callback();await refresh(); } catch(e) { toast(e.message,true); } finally {busy=false;updateButtons();}
}
function attention(d) { return d.status==='Открыта' && (d.days>=7 || !d.next_step.trim()); }
function setView(next) {
  view=next;$$('.view').forEach(el=>el.hidden=el.id!==`view-${view}`);
  $$('.nav-item').forEach(el=>{el.classList.toggle('active',el.dataset.view===view);el.setAttribute('aria-current',el.dataset.view===view?'page':'false');});
  $('#breadcrumb').textContent=({workspace:'Диалог с агентом',history:'Проверки ДЗ',rules:'Возможности агента'})[view];
}
function renderStats() {
  const deals=state.deals, count=deals.filter(attention).length;
  const awaiting=state.runs.filter(r=>r.status==='awaiting_confirmation').length;
  $('#stats').innerHTML=[
    ['Всего сделок',deals.length,'В учебной базе','briefcase',''],
    ['Открыты',deals.filter(d=>d.status==='Открыта').length,'В активной работе','circle',''],
    ['Требуют внимания',count,'По правилам анализа','alert','attention'],
    ['На согласовании',awaiting,awaiting?'План ждёт вашего решения':'Изменения под контролем','shield','approval'],
  ].map(([title,value,caption,name,cls])=>`<div class="stat ${cls}"><div><div class="stat-title">${title}</div><div class="stat-number">${value}</div><div class="stat-caption">${caption}</div></div><div class="stat-icon">${icon(name)}</div></div>`).join('');
  $('#attention-count').textContent=count;
}
function renderDeals() {
  const deals=state.deals.filter(d=>filter!=='attention'||attention(d));
  $('#record-count').textContent=`${deals.length} ${deals.length===1?'запись':deals.length>=2&&deals.length<=4?'записи':'записей'}`;
  $('#deals-body').innerHTML=deals.map(d=>`<tr data-deal-id="${d.id}" class="${d.status==='Закрыта'?'deal-closed':attention(d)?'deal-attention':''}"><td><div class="deal-name"><button class="deal-chat-button" data-discuss-deal="${escape(d.name)}">${escape(d.name)}</button><span class="deal-meta">#00${d.id}</span></div></td><td><span class="crm-status ${d.status==='Закрыта'?'closed':'open'}">${d.status}</span></td><td><span class="days-value ${d.status==='Закрыта'?'closed':d.days>=7?'overdue':''}">${d.days>=7?'<span class="status-dot"></span>':''}${d.days} ${d.days===2||d.days===3?'дня':'дней'}</span></td><td>${d.next_step?`<span class="next-step">${escape(d.next_step)}</span>`:`<span class="next-step ${d.status==='Открыта'?'missing':''}">${d.status==='Открыта'?icon('alert')+'Не указан':'—'}</span>`}</td><td><span class="priority ${d.priority==='Высокий'?'high':''}">${d.priority==='Высокий'?icon('check'):''}${d.priority}</span></td></tr>`).join('');
}
function renderHistory() {
  const tests=state.runs.filter(r=>!r.conversationId);
  $('#history-count').textContent=tests.length;
  $('#history-list').innerHTML=tests.length?tests.map(r=>`<button class="history-card panel wide" data-run="${r.id}"><div><h2>${r.scheduledAt?'Запланированная проверка':r.answer?'Информационный вопрос':'Учебная проверка'}${r.mode==='demo'?'<span class="demo-tag">ДЕМО</span>':''}</h2><p>${date(r.createdAt)} · ${escape(r.modelLabel || r.model)} · ${r.calls}/${r.limit} обращений</p></div>${badge(r)}</button>`).join(''):'<div class="panel history-empty">Здесь пока нет проверок.</div>';
}
function changeRow(label,oldValue,newValue) { return `<div class="change-row"><span>${label}</span><div class="change-values"><del>${escape(oldValue||'Не указан')}</del><span class="change-divider">→</span><ins>${escape(newValue)}</ins></div></div>`; }
function renderRun(force=false) {
  const run=state.runs.find(r=>r.id===selectedId);
  if(!run)return;
  const signature=JSON.stringify(run);
  if(!force && signature===lastRunSignature)return;
  lastRunSignature=signature;
  const wasOpen=$('#run-panel .log-details')?.open;
  const openEntries=new Set([...document.querySelectorAll('#run-panel .log-entry details[open]')].map(e=>e.dataset.entry));
  const plan=run.plan;
  const announce=`${run.id}:${run.status}`;
  if(view==='history'&&announce!==lastAnnounced){$('#announcer').textContent=`Анализ: ${labels[run.status]}. ${run.report}`;lastAnnounced=announce;}
  $('#run-panel').innerHTML=`<div class="run-head"><div class="run-title-group"><h2>${run.answer?'Ответ агента':plan?'План изменений':'Ход анализа'}${run.mode==='demo'?'<span class="demo-tag">ДЕМО БЕЗ МОДЕЛИ</span>':''}</h2><p>${date(run.createdAt)} · Запуск ${run.id.slice(0,8)} · ${escape(run.modelLabel || run.model)}</p></div>${badge(run)}</div>
    <p class="run-message">${escape(run.report || (run.status==='scheduled'?`Анализ начнётся ${date(run.scheduledAt)}. До подтверждения запись запрещена.`:'Агент работает с инструментами. Сделки остаются без изменений.'))}</p>
    ${plan?`<div class="plan-list">${plan.changes.map(c=>`<article class="plan-card"><h3>${escape(c.before.name)}<small>#00${c.id}</small></h3><div class="plan-reason">${escape(c.reason)}</div>${c.before.priority!==c.priority?changeRow('Приоритет',c.before.priority,c.priority):''}${c.before.next_step!==c.next_step?changeRow('Следующий шаг',c.before.next_step,c.next_step):''}${c.before.next_step===c.next_step?`<div class="unchanged-note">Следующий шаг сохранён: ${escape(c.next_step)}</div>`:''}</article>`).join('')}${!plan.changes.length?'<p class="run-message">Нет сделок, требующих внимания.</p>':''}</div>`:''}
    ${run.status==='awaiting_confirmation'?`<div class="approval-box"><p>Проверьте план. Будут применены только указанные изменения. Остальные поля и сделки останутся прежними.</p><div class="approval-actions"><button class="button primary" data-decision="true">${icon('check')}Подтвердить изменения</button><button class="button danger" data-decision="false">Отклонить</button></div><div class="fingerprint">План ${plan.id.slice(0,8)} · SHA-256 ${plan.hash.slice(0,12)}</div></div>`:''}
    ${run.verification?.ok?`<div class="verification"><div class="verification-title">${icon('shield')}Повторное чтение: проверены все ${run.verification.all_deals_checked} сделок</div>${run.verification.rows.map(row=>`<div class="verification-row">${row.name}<span>${icon('check')}Все поля совпадают</span></div>`).join('')}</div>`:''}
    <div class="run-bottom"><span>${icon('gauge')}${run.calls} / ${run.limit} обращений${run.mode==='openai'?` · ${run.tokens.toLocaleString('ru-RU')} токенов`:''}</span><a href="/api/report?id=${run.id}" download>Скачать отчёт</a></div>
    <details class="log-details" ${wasOpen?'open':''}><summary>${icon('list')}Журнал инструментов <span class="count-tag">${run.logs.length}</span></summary><div class="log-list">${run.logs.map((log,i)=>`<div class="log-entry"><time>${time(log.at)}</time><div><strong>${escape(log.tool)}</strong><details data-entry="${i}" ${openEntries.has(String(i))?'open':''}><summary>Аргументы и результат</summary><pre>${escape(JSON.stringify({arguments:log.args,result:log.result},null,2))}</pre></details></div></div>`).join('')||'<p class="run-message">Вызовов инструментов пока нет.</p>'}</div></details>`;
}
function updateButtons() {
  const running=state?.runs.some(r=>r.status==='running');
  $('#reset-button').disabled=busy||running;
  $('#schedule-button').disabled=busy||(mode==='openai'&&!state?.config.hasKey);
  $('#test-analyze').disabled=busy||(mode==='openai'&&!state?.config.hasKey);
  $('#test-small-limit').disabled=busy||(mode==='openai'&&!state?.config.hasKey);
  $('#model-profile').disabled=busy||!state?.config.hasKey;
  $('#limit-button').textContent=`Лимит: ${limit}`;
  $$('#run-panel [data-decision]').forEach(b=>b.disabled=busy);
  chat?.updateControls(busy);
}
async function refresh() {
  try {
    const next=await api('/api/state');
    const changed=JSON.stringify(next)!==JSON.stringify(state);state=next;
    if(!initialized){
      initialized=true;mode=state.config.hasKey?'openai':'demo';
      const tests=state.runs.filter(r=>!r.conversationId);
      selectedId=tests.find(pending)?.id||tests[0]?.id;
      $('#assignment-text').textContent=state.config.assignment;
    }
    $('#connection').innerHTML='<span class="status-dot"></span>Сервер подключён';
    if(changed){
      $('#model-profile').value=state.config.profile;
      renderStats();renderDeals();renderHistory();renderRun();chat?.render(state);
    }
    updateButtons();
  } catch(e){$('#connection').textContent='Нет связи с сервером';if(!initialized)toast('Не удалось подключиться к локальному серверу.',true);}
}
function openSettings(){if(!state)return;$('#mode').value=mode;$('#mode option[value=openai]').disabled=!state.config.hasKey;$('#limit').value=limit;$('#key-status').textContent=state.config.hasKey?`Ключ подключён на сервере · ${state.config.model}`:'Ключ пока не подключён. Создадим его через защищённую форму в чате.';$('#settings-dialog').showModal();}
function selectRun(id){selectedId=id;lastRunSignature='';setView('history');renderRun(true);$('#run-panel').scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'start'});}
$$('.nav-item').forEach(b=>b.addEventListener('click',()=>setView(b.dataset.view)));
$$('[data-filter]').forEach(b=>b.addEventListener('click',()=>{filter=b.dataset.filter;$$('[data-filter]').forEach(n=>{n.classList.toggle('selected',n===b);n.setAttribute('aria-pressed',String(n===b));});renderDeals();}));
$('#settings-button').addEventListener('click',openSettings);$('#limit-button').addEventListener('click',openSettings);
$('#model-profile').addEventListener('change',()=>action(async()=>{await api('/api/settings',{profile:$('#model-profile').value});toast('Модель выбрана для следующих запусков.');}));
$('#settings-form').addEventListener('submit',e=>{e.preventDefault();limit=Number($('#limit').value);mode=$('#mode').value;$('#settings-dialog').close();updateButtons();toast('Настройки применены к следующим запускам.');});
$$('.close-dialog').forEach(b=>b.addEventListener('click',()=>b.closest('dialog').close()));
$$('dialog').forEach(d=>d.addEventListener('click',e=>{if(e.target===d){const r=d.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)d.close();}}));
async function runLesson(testLimit=limit){await action(async()=>{const result=await api('/api/runs',{mode,profile:state.config.profile,limit:testLimit,instruction:state.config.assignment});selectedId=result.id;lastRunSignature='';toast('Учебная проверка запущена.');});}
$('#test-analyze').addEventListener('click',()=>void runLesson());
$('#test-small-limit').addEventListener('click',()=>void runLesson(1));
$('#reset-button').addEventListener('click',()=>$('#reset-dialog').showModal());
$('#reset-form').addEventListener('submit',e=>{e.preventDefault();$('#reset-dialog').close();action(async()=>{await api('/api/reset',{});selectedId=null;lastRunSignature='';$('#run-panel').innerHTML=emptyRunHTML;renderIcons($('#run-panel'));toast('Пять учебных сделок восстановлены.');});});
function setMinute(){const d=new Date(Date.now()+60000);const local=new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,19);$('#scheduled-at').value=local;}
$('#minute-button').addEventListener('click',setMinute);
$('#schedule-button').addEventListener('click',()=>{setMinute();$('#timezone-label').textContent=`(${Intl.DateTimeFormat().resolvedOptions().timeZone})`;$('#schedule-dialog').showModal();});
$('#schedule-form').addEventListener('submit',e=>{e.preventDefault();action(async()=>{const scheduledAt=new Date($('#scheduled-at').value).getTime();const result=await api('/api/runs',{mode,profile:state.config.profile,limit,instruction:state.config.assignment,scheduledAt});selectedId=result.id;lastRunSignature='';$('#schedule-dialog').close();toast('Запуск назначен. Оставьте сервер включённым.');});});
document.addEventListener('click',e=>{
  const decision=e.target.closest('[data-decision]');
  if(decision){action(async()=>{const run=state.runs.find(r=>r.id===(decision.dataset.id||selectedId));const approved=decision.dataset.decision==='true';await api('/api/decide',{id:run.id,approved,planHash:decision.dataset.hash||run.plan.hash});});return;}
  const cancel=e.target.closest('[data-cancel]');if(cancel){action(async()=>{await api('/api/cancel',{id:cancel.dataset.cancel});toast('Запланированный запуск отменён.');});return;}
  const history=e.target.closest('[data-run]');if(history)selectRun(history.dataset.run);
});
chat=mountChat({api,getState:()=>state,refresh,icon,escape,date,time,onError:message=>toast(message,true),onOpen:()=>setView('workspace')});
await refresh();setInterval(refresh,1000);
