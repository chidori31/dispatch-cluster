const $ = (id) => document.getElementById(id),
  esc = (v) =>
    String(v ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;'),
  when = (t) => new Date(t).toLocaleTimeString('ru'),
  dialog = $('dialog')
function selectView(view) {
  document.querySelector('main').dataset.view = view
  document.querySelectorAll('#navigation button').forEach(b => {
    if (b.dataset.view === view) b.setAttribute('aria-current', 'page')
    else b.removeAttribute('aria-current')
  })
}
document.querySelectorAll('#navigation button').forEach(b => b.onclick = () => selectView(b.dataset.view))
let tag = ''
let key = location.hash.slice(1) || sessionStorage.dispatch || '',
  s,
  last = {},
  timer
history.replaceState(null, '', '/')
const states = {
  done: 'Готово',
  running: 'В работе',
  queued: 'В очереди',
  error: 'Ошибка',
  limit: 'Пауза',
  approval: 'Подтверждение',
  cancelled: 'Отменено',
}
const button = (op, id, text, cl = '') =>
  '<button type="button" class="' +
  cl +
  '" data-op="' +
  op +
  '" data-id="' +
  esc(id) +
  '">' +
  esc(text) +
  '</button>'
const opt = (k, v, on = false) =>
  '<option value="' +
  esc(k) +
  '" ' +
  (on ? 'selected' : '') +
  '>' +
  esc(v) +
  '</option>'
const agent = (id) => s.agents.find((a) => a.id === id)
const target = () => (s.lead === 'owner' ? 'team' : 'lead')
const error = (e) => {
  let el = dialog.open ? $('problem') : $('toast')
  el.hidden = false
  el.textContent = e.message
  clearTimeout(timer)
  timer = setTimeout(() => (el.hidden = true), 6500)
}
window.onunhandledrejection = (e) => error(e.reason)
async function req(data) {
  const r = await fetch(data ? '/action' : '/state', {
    method: data ? 'POST' : 'GET',
    headers: {
      ...(!data && tag ? { 'If-None-Match': tag } : {}),
      Authorization: 'Bearer ' + key,
      'Content-Type': 'application/json',
    },
    body: data ? JSON.stringify(data) : undefined,
  })
  if (r.status === 304) return s
  if (r.status === 401) {
    sessionStorage.removeItem('dispatch')
    throw Error('Нужен ключ владельца из ссылки на TITAN')
  }
  const result = await r.json()
  if (!data && r.ok)
    Object.defineProperty(result, 'etag', { value: r.headers.get('ETag') })
  if (!r.ok) throw Error(result.error)
  return result
}
function modal(html) {
  $('content').innerHTML = html + '<p class="bad" id="problem"></p>'
  if (!dialog.open) dialog.showModal()
}
$('close').onclick = () => dialog.close()
dialog.onclose = () => ($('content').innerHTML = '')
function login() {
  modal(
    '<h2>Вход в Dispatch</h2><p>Введите секретную часть после # из ссылки, которую показал сервер на TITAN.</p><form id="auth"><input type="password" id="secret" required><button class="lime">Войти</button></form>',
  )
  $('auth').onsubmit = async (e) => {
    e.preventDefault()
    key = $('secret').value.trim()
    await req()
    dialog.close()
    refresh()
  }
}
function render(id, html) {
  if (last[id] !== html && !$(id).contains(document.activeElement)) {
    last[id] = html
    $(id).innerHTML = html
  }
}
function meter(name, val, label) {
  return (
    '<div class="meter"><div class="row">' +
    name +
    '<span>' +
    esc(label) +
    '</span></div><div class="track"><div style="width:' +
    Math.min(100, Math.max(0, val || 0)) +
    '%"></div></div></div>'
  )
}
function route() {
  const selected = agent($('target').value)
  const restricted = $('confidential').checked
  const blocked = restricted && (selected?.type !== 'Ollama' || selected.node === 'NOMAD' || /cloud/i.test(selected.model))
  const submit = $('send').querySelector('button')
  submit.disabled = blocked
  submit.textContent = blocked ? 'Выберите локального агента' : 'Отправить ↗'
  $('route').textContent =
    $('target').value === 'team'
      ? s.lead === 'owner'
        ? 'Участники без Codex и поиска'
        : 'Все участники без паузы'
      : $('target').value === 'lead'
        ? 'План → исполнители'
        : 'Личное поручение'
}
$('target').onchange = route
$('confidential').onchange = route
for (const [value,label] of Object.entries(states)) {
  $('queue-state').add(new Option(label,value))
}
for (const id of ['queue-query','queue-state','queue-node']) {
  $(id).oninput = drawQueue
}
$('queue-reset').onclick = () => {
  for(const id of ['queue-query','queue-state','queue-node']) $(id).value=''
  drawQueue()
  $('queue-query').focus()
}
const stages = new Map([
  ['direct','Прямое поручение'], ['plan','Планирование'], ['work','Выполнение'],
  ['summary','Сводка'], ['quote','Расчёт предложения'],
])
const stageName = job => stages.get(job.stage) || 'Поручение'

function stageHistory(job) {
  const steps = job.group ? s.jobs.filter(other => other.group === job.group).reverse() : [job]
  return '<h3>Этапы выполнения</h3><ol class="stage-history">' +
    steps.map(step => '<li' + (step.id === job.id ? ' aria-current="step"' : '') + '>' +
      '<b>' + stageName(step) + '</b> · ' + esc(step.name) + ' · ' +
      esc(states[step.state]) + '<br><small>' + esc(step.on || 'Без назначения') +
      ' · ' + when(step.changed ?? step.at) + '</small>' +
      (step.note ? '<p class="bad">' + esc(step.note) + '</p>' : '') + '</li>').join('') +
    '</ol>'
}
function drawQueue() {
  if(!s)return
  const filter=$('queue-state').value, node=$('queue-node').value
  const query=$('queue-query').value.trim().toLowerCase()
  const matching=s.jobs.filter(j=>
    (!filter||j.state===filter)&&(!node||j.on===node)&&
    [j.name,j.model,j.executedModel,j.task,j.id,stageName(j)].some(x=>String(x??'').toLowerCase().includes(query)))
  const counts=state=>s.jobs.filter(j=>j.state===state).length
  const summary='Показано '+matching.length+' из '+s.jobs.length+' · В очереди '+counts('queued')+' · В работе '+counts('running')+' · Ошибок '+counts('error')
  if($('queue-stats').textContent!==summary)$('queue-stats').textContent=summary
  render('queue-list', matching.map(j=>{
    const failure=j.lastFailure
    const history=failure?'<small class="retry">Последний сбой · '+esc(failure.node)+' · '+esc(failure.reason)+' · '+when(failure.at)+'</small>':''
    const status=j.state==='queued'&&j.on?'Последний узел: '+j.on:j.on||'Без назначения'
    return '<article><div><time>'+when(j.at)+' · '+esc(j.id.slice(0,8))+'</time>'+
      '<h2>'+esc(j.task.slice(0,135))+(j.task.length>135?'…':'')+'</h2>'+
      '<small>'+stageName(j)+' · '+esc(j.name)+' · '+modelRoute(j)+' · '+esc(status)+' · Повторов: '+(j.retries||0)+'</small>'+
      history+(j.note?'<p>'+esc(j.note)+'</p>':'')+'</div><div><b class="'+
      (['error','limit'].includes(j.state)?'bad':'green')+'">'+esc(states[j.state])+'</b>'+
      button('show',j.id,'Открыть')+
      (['queued','running','approval'].includes(j.state)?button('cancel',j.id,'Отменить'):'')+'</div></article>'
  }).join('') || '<p class="queue-empty">'+(s.jobs.length?'Задач с такими параметрами нет.':'Задач пока нет. Создайте поручение в чате.')+'</p>')
}
const usd = n => (n / 1e6).toLocaleString('ru', {maximumFractionDigits:6}) + ' USD'
function checkAllowance(job) {
  const b = s.httpBudget
  if (!b || job.kind === 'Codex') return {}
  if (b.blocked) return {error:'Проверьте системную дату и счётчик HTTP.'}
  if (b.limit != null && b.attempts >= b.limit) return {error:'Дневной лимит запросов исчерпан.'}
  if (b.dailyMicroUSD == null) return {}
  const price = agent(job.aid)?.reserveMicroUSD
  if (price == null) return {error:'Для модели не задан резерв на запрос.'}
  if (b.reservedMicroUSD == null) return {error:'Расход за предыдущие запросы неизвестен.'}
  const balance = b.dailyMicroUSD - b.reservedMicroUSD
  if (price > balance) return {error:'Недостаточно дневного бюджета HTTP.'}
  return {notice:'Резерв на этот вызов ' + usd(price) + '. После него останется ' + usd(balance-price) + '.'}
}
function draw() {
  const budget = s.httpBudget, panel = $('http-budget')
  panel.hidden = !budget
  if (budget) {
    const count = budget.limit == null ? budget.attempts : budget.attempts + ' из ' + budget.limit
    const cost = budget.dailyMicroUSD == null ? '' : budget.reservedMicroUSD == null
      ? ' · Расход неизвестен, запросы приостановлены'
      : ' · Резерв ' + usd(budget.reservedMicroUSD) + ' из ' + usd(budget.dailyMicroUSD)
    panel.textContent = budget.blocked ? 'HTTP приостановлен. Проверьте дату и счётчик.'
      : 'HTTP за ' + budget.day + ' UTC · Запросы ' + count + cost
  }
  drawQueue()
  const human = s.lead === 'owner',
    aa = [...s.agents].sort((a, b) => b.priority - a.priority),
    jobs = s.jobs
  $('projects').hidden = !s.managesProjects && !s.managerPort
  $('project-path').textContent = s.project || ''
  $('lead').textContent = human
    ? 'Вы руководите'
    : (agent(s.lead)?.name || '—') + ' руководит'
  $('take').textContent = human ? 'Назначить ИИ' : 'Взять управление'
  render(
    'modes',
    s.modes
      .filter((m) => m !== 'STOP')
      .map((m) => button('mode', m, ({AUTO:'Автоматически',CODING:'Разработка',GAMING:'Игры',MINING:'Майнинг',ECO:'Экономия'})[m] || m, s.mode === m ? 'active' : ''))
      .join(''),
  )
  $('stop').textContent = s.mode === 'STOP' ? 'Остановлено' : 'Остановить работу'
  render(
    'nodes',
    s.nodes
      .map((n) => {
        const m = n.stats || {},
          ok = n.online
        return (
          '<div class="node"><div class="row"><b>' +
          n.name +
          '</b><small class="' +
          (ok ? 'green' : '') +
          '">● ' +
          (ok ? 'на связи' : 'вне сети') +
          '</small></div>' +
          (ok
            ? meter(
                'GPU',
                m.gpu,
                (m.gpu ?? '—') + '% · ' + (m.temp ?? '—') + ' °C',
              ) +
              meter('CPU', m.cpu, (m.cpu ?? '—') + '%') +
              meter(
                'RAM',
                100 - (100 * m.free) / m.ram,
                m.free + ' / ' + m.ram + ' ГБ своб.',
              ) +
              '<small>VRAM ' +
              (m.vram ?? '—') +
              ' / ' +
              (m.max ?? '—') +
              ' МБ<br>Моделей ' +
              n.tags.length +
              ' · майнер ' +
              esc(n.mining) +
              '</small>'
            : '<p>' +
              (s.paired
                ? 'Ожидание запуска Worker'
                : 'Можно подключить позже') +
              '</p>') +
          '<select aria-label="' +
          n.name +
          '" data-node="' +
          n.name +
          '">' +
          s.profiles
            .map((p) =>
              opt(
                p,
                {
                  FULL: 'Все нагрузки',
                  AI: 'Только ИИ',
                  MINING: 'Только майнинг',
                  CLIENT: 'Только управление',
                }[p],
                n.mode === p,
              ),
            )
            .join('') +
          '</select></div>'
        )
      })
      .join(''),
  )
  render(
    'events',
    s.log
      .map((l) => '<p><time>' + when(l.at) + '</time>' + esc(l.msg) + '</p>')
      .join(''),
  )
  render(
    'agents',
    button('seed', '', '＋ Готовые локальные профили') + aa
      .map(
        (a) =>
          '<div class="agent"><div class="row"><b>' +
          esc(a.name) +
          '</b><span class="rank">' +
          a.priority +
          '/100</span></div><p>' +
          esc(a.role) +
          ' · ' +
          esc(a.type === 'Ollama' ? a.node : a.type) +
          '</p><small>' +
          esc(a.model.slice(0, 55)) +
          ' ' +
          (a.type === 'Codex' || a.type === 'Ollama'
            ? ''
            : a.keySet
              ? '· ключ задан'
              : '· без ключа') +
          (a.reserveMicroUSD === undefined ? '' : a.reserveMicroUSD === null
            ? ' · Нет резерва, запросы приостановлены'
            : ' · Резерв на запрос ' + usd(a.reserveMicroUSD)) +
          '</small><p class="' +
          (a.blocked ? 'bad' : 'green') +
          '">' +
          (a.blocked
            ? 'Пауза / лимит'
            : !a.enabled
              ? 'Выключен'
              : a.id === s.lead
                ? 'Руководитель'
                : a.inTeam
                  ? 'В команде'
                  : 'По запросу') +
          '</p><div class="row">' +
          button('edit', a.id, 'Изменить') +
          button('block', a.id, a.blocked ? 'Снять паузу' : 'Пауза') +
          (s.lead !== a.id &&
          a.enabled &&
          !a.blocked &&
          !s.search.includes(a.type)
            ? button('lead', a.id, 'Во главе')
            : '') +
          '</div></div>',
      )
      .join(''),
  )
  const t = $('target'),
    prev = t.value,
    opts =
      (human ? '' : opt('lead', 'Руководителю')) +
      opt('team', 'Всей команде') +
      aa
        .filter((a) => a.enabled && !a.blocked)
        .map((a) => opt(a.id, a.name + ' · ' + a.role))
        .join('')
  if (last.opts !== opts || last.lead !== s.lead) {
    t.innerHTML = opts
    t.value =
      last.lead === s.lead && [...t.options].some((o) => o.value === prev)
        ? prev
        : target()
    last.opts = opts
    last.lead = s.lead
    route()
  }
  const memory = $('memory'), selectedMemory = memory.value
  const memoryOptions = opt('auto', 'Продолжить последнюю задачу') + opt('new', 'Новая задача (без контекста)') + jobs.filter(j => j.state === 'done' && j.answer).map(j => opt(j.id, j.name + ' · ' + when(j.at) + ' · ' + j.task.slice(0, 60))).join('')
  if (last.memory !== memoryOptions) {
    memory.innerHTML = memoryOptions
    memory.value = [...memory.options].some(o => o.value === selectedMemory) ? selectedMemory : 'auto'
    last.memory = memoryOptions
  }
  $('counts').textContent =
    jobs.length +
    ' задач · ' +
    jobs.filter((j) => j.state === 'running').length +
    ' в работе · ' +
    jobs.filter((j) => j.state === 'approval').length +
    ' ждут'
  const f = $('feed'),
    bottom = f.scrollHeight - f.clientHeight - f.scrollTop < 65
  const html =
    [...jobs]
      .reverse()
      .map(
        (j) =>
          '<article><div class="row"><time>' +
          when(j.at) +
          ' / ' +
          esc(j.group?.slice(0, 5)) + ' · ' + stageName(j) +
          '</time><b>' +
          esc(j.source) +
          ' <span class="green">→</span> ' +
          esc(j.name) +
          '</b><span class="' +
          (['error', 'limit'].includes(j.state) ? 'bad' : 'blue') +
          '">' +
          states[j.state] +
          '</span></div><small>' +
          (j.confidential ? 'Конфиденциально · TITAN · ' : '') +
          esc(j.on || j.kind) +
          ' · ' +
          esc(j.role) +
          ' · ' +
          modelRoute(j) +
          '</small><pre>' +
          esc(j.task.slice(0, 650)) +
          (j.task.length > 650 ? '…' : '') +
          '</pre>' +
          (j.answer ? '<pre class="answer">' + esc(j.answer) + '</pre>' : '') +
          '<p class="bad">' +
          esc(j.note) +
          (j.cut ? ' Лимит ответа — проверьте полноту.' : '') +
          '</p><div class="row">' +
          button('show', j.id, 'Полностью') +
          (j.quoteVersion
            ? button('quote_version', j.id, j.quoteApproval ? 'Согласовано · открыть' : 'Проверить черновик')
            : '') +
          (j.state === 'approval'
            ? button('approve', j.id, 'Проверить отправку', 'lime')
            : '') +
          (['running', 'approval', 'queued'].includes(j.state)
            ? button('cancel', j.id, 'Отмена')
            : '') +
          button('reuse', j.id, 'Продолжить') +
          (j.answer ? button('review', j.id, 'На ревью') : '') +
          '<small>токены ' +
          (j.input ?? '—') +
          ' / ' +
          (j.output ?? '—') +
          '</small></div></article>',
      )
      .join('') ||
    '<div class="empty"><small class="green">01 / ПЕРВОЕ ПОРУЧЕНИЕ</small><h2>Соберите команду.<br>Дайте ей задачу.</h2><p>Добавьте модель Ollama или API. Можно поручить план Codex или самому встать во главе и написать всей команде.</p><svg class="map" viewBox="0 0 480 96"><path d="M12 48H130L175 14H320L368 48H460M130 48L175 82H320L368 48M130 48H368"/><circle cx="12" cy="48" r="5"/><circle cx="460" cy="48" r="5"/><text x="12" y="34">ЗАДАЧА</text><text x="208" y="11">TITAN</text><text x="208" y="44">NOMAD</text><text x="208" y="78">API</text><text x="385" y="34">РЕЗУЛЬТАТ</text></svg>' +
      button('new', '', '＋ Добавить агента') +
      '</div>'
  if (
    html !== last.feed &&
    !f.contains(document.activeElement) &&
    !window.getSelection().toString()
  ) {
    last.feed = html
    f.innerHTML = html
    if (bottom) f.scrollTop = f.scrollHeight
  }
}
let seq = 0
async function refresh() {
  let n = ++seq
  try {
    const x = await req()
    if (n !== seq || !x) return
    s = x
    tag = x.etag
    sessionStorage.dispatch = key
    draw()
    $('status').textContent =
      s.mode + ' · ' + (s.write ? 'запись в проект' : 'Codex только чтение')
  } catch (e) {
    $('status').textContent = 'Нет связи с TITAN'
    if (e.message.includes('ключ владельца') && !dialog.open) login()
  }
}
const act = async (b) => {
  const r = await req(b)
  await refresh()
  return r
}
function editor(a = {}) {
  modal(
    '<h2>' +
      esc(a.name || 'Новый агент') +
      '</h2><form id="profile"><label>Имя<input name="name" required maxlength="48" value="' +
      esc(a.name) +
      '"></label><label>Протокол<select name="type" id="type">' +
      s.types
        .filter((t) => (a.id ? t === a.type : t !== 'Codex'))
        .map((t) =>
          opt(
            t,
            {
              Compatible: 'Свой · OpenAI Chat',
              CustomMessages: 'Свой · Anthropic Messages',
              CustomResponses: 'Свой · Responses',
            }[t] || t,
            t === a.type,
          ),
        )
        .join('') +
      '</select></label><div id="options"></div><label>Роль<input name="role" required value="' +
      esc(a.role || 'Разработчик') +
      '"></label><label>Инструкции<textarea name="instructions" maxlength="1500">' +
      esc(a.instructions) +
      '</textarea></label><label>Приоритет 0–100<input type="number" min="0" max="100" name="priority" required value="' +
      (a.priority ?? 50) +
      '"></label><label><input type="checkbox" name="enabled" ' +
      (a.enabled !== false ? 'checked' : '') +
      '> Активен</label><label><input type="checkbox" name="inTeam" ' +
      (a.inTeam !== false ? 'checked' : '') +
      '> Включать в общую рассылку ИИ</label><p>Поиск доступен по прямому запросу. Код и ключи в инструкции не вставляйте.</p><button class="lime">Сохранить</button> ' +
      (a.id && a.type !== 'Codex'
        ? button('remove', a.id, 'Удалить', 'bad')
        : '') +
      '</form>',
  )
  const fields = () => {
    const t = $('type').value,
      local = t === 'Ollama',
      tags = [
        ...new Set(s.nodes.filter((n) => n.online).flatMap((n) => n.tags)),
      ]
    $('options').innerHTML =
      t === 'Codex'
        ? '<p>Codex CLI · ' + esc(s.project) + '</p>'
        : (local
            ? '<label>Рассуждения<select name="think">' + ['auto','off','on'].map(v => opt(v, {auto:'Авто (модель)',off:'Выключены',on:'Включены'}[v],v === (a.think || 'auto'))).join('') + '</select></label><label>Лимит токенов ответа<select name="maxOutput">' + [512,1024,1536,2048,4096].map(v => opt(v,v,v === (a.maxOutput || 2048))).join('') + '</select></label><label>Узел<select name="node">' +
              ['AUTO', 'TITAN', 'NOMAD']
                .map((n) => opt(n, n, n === a.node))
                .join('') +
              '</select></label><label>Контекст<select name="ctx">' +
              [4096, 8192, 16384, 32768]
                .map((n) => opt(n, n, n === (a.ctx || 8192)))
                .join('') +
              '</select></label>'
            : '') +
          (s.custom.includes(t) || t === 'Cloudflare'
            ? '<label>' +
              (t === 'Cloudflare'
                ? 'Account ID'
                : 'Полный адрес POST с путём, например https://host/v1/chat/completions') +
              '<input name="url" required value="' +
              esc(a.url) +
              '"></label>'
            : '') +
          (s.search.includes(t)
            ? ''
            : '<label>Модель<input name="model" list="models" required value="' +
              esc(
                a.model ||
                  (t === 'Z.ai' ? 'glm-4.7-flash' : local ? tags[0] : '') ||
                  '',
              ) +
              '"></label><datalist id="models">' +
              (local ? tags : []).map((x) => opt(x, x)).join('') +
              '</datalist>') +
          (local
            ? ''
            : '<label>Ключ до остановки сервера<input type="password" autocomplete="off" name="key" placeholder="' +
              (a.keySet ? 'Сохранён в памяти' : 'Введите новый ключ') +
              '"></label><label><input type="checkbox" name="forget"> Удалить старый ключ</label><p>Только доверенные адреса. Смена URL сбрасывает ключ. Проверьте стоимость и ограничения самостоятельно.</p>')
  }
  $('type').onchange = fields
  fields()
  $('profile').onsubmit = async (e) => {
    e.preventDefault()
    const x = Object.fromEntries(new FormData(e.target)),
      { key, forget, ...rest } = x
    await act({
      op: 'agent',
      agent: { ...rest, id: a.id, enabled: !!x.enabled, inTeam: !!x.inTeam },
      key,
      forget: !!forget,
    })
    dialog.close()
  }
}
$('mcp').onclick = () =>
  modal(
    '<h2>Подключение Codex</h2><p>Если используете настольный Codex, выберите Settings → MCP servers → Add server → STDIO. Укажите имя dispatch-cluster. Команда и единственный аргумент по порядку</p><pre>' +
      esc(s.cli) +
      '\n' +
      esc(s.mcp) +
      '</pre><p>Перезапустите сервер. Попросите Codex вызвать dispatch_cluster с op=list, затем submit с target и task и проверить ответ через read с id поручения.</p><p>Для вызова Codex из самой панели нужен Codex CLI. Рабочая папка</p><pre>' +
      esc(s.project) +
      '</pre>',
  )
$('add').onclick = () => editor()
$('take').onclick = async () => {
  if (s.lead !== 'owner') {
    await act({ op: 'lead', id: 'owner' })
    $('target').value = 'team'
    route()
    $('task').focus()
  } else
    modal(
      '<h2>Выберите руководителя</h2>' +
        s.agents
          .filter((a) => a.enabled && !a.blocked && !s.search.includes(a.type))
          .map((a) => button('lead', a.id, a.name))
          .join(' ') +
        '<p>Исполнители получают план после ответа руководителя.</p>',
    )
}
$('nodes').onchange = (e) =>
  act({ op: 'profile', name: e.target.dataset.node, mode: e.target.value })
$('pair').onclick = () =>
  modal(
    '<h2>Подключение NOMAD</h2><p>На TITAN настройте Tailscale Serve для порта 41732. Введите адрес из консоли Tailscale. Новый ключ отключит предыдущий ноутбук.</p><input id="host" placeholder="https://titan.example.ts.net">' +
      button('generate', '', 'Создать worker.json', 'lime'),
  )
$('send').onsubmit = async (e) => {
  e.preventDefault()
  const parent = $('memory').value === 'new' ? undefined : $('memory').value === 'auto' ? s.jobs.filter(j => j.state === 'done' && j.answer).sort((a,b) => b.changed-a.changed)[0]?.id : $('memory').value
  if (s.jobs.find(j => j.id === parent)?.confidential) {
    $('confidential').checked = true
    route()
    if ($('send').querySelector('button').disabled) return
  }
  await act({
    op: 'submit',
    confidential: $('confidential').checked,
    task: $('task').value,
    target: $('target').value,
    asLead: s.lead === 'owner',
    parent,
  })
  $('task').value = ''
  $('feed').scrollTop = $('feed').scrollHeight
}
$('stop').onclick = () => act({ op: 'mode', mode: 'STOP' })
$('clear').onclick = () => {
  if (confirm('Удалить завершённые задачи и их историю? Агенты больше не смогут использовать этот контекст.'))
    return act({ op: 'clear' })
}
document.addEventListener('click', async (e) => {
  const { id, op } = e.target.dataset
  if (!op) return
  e.target.blur()
  const j = s.jobs.find((x) => x.id === id)
  if (op === 'generate') {
    const url = new URL($('host').value)
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.ts.net'))
      throw Error('Нужен адрес HTTPS в сети .ts.net')
    const r = await act({ op: 'pair' }),
      a = document.createElement('a')
    a.href = URL.createObjectURL(
      new Blob([JSON.stringify({ host: url.origin, key: r.key })], {
        type: 'application/json',
      }),
    )
    a.download = 'worker.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 2000)
    dialog.close()
    return
  }
  if (op === 'seed') {
    const r = await act({op:'seed'})
    modal('<h2>Локальные профили</h2><p>' + esc(r.added.length ? r.added.join(', ') : 'Нет новых подходящих моделей. Проверьте Ollama.') + '</p>')
    return
  }
  if (op === 'edit' || op === 'new') return editor(agent(id))
  if (op === 'mode') return act({ op, mode: id })
  if (op === 'reuse' || op === 'review') {
    selectView('chat')
    $('memory').value = j.id
    if (j.confidential) $('confidential').checked = true
    $('task').value = op === 'review' ? 'Проверь решение и предложи тесты.' : ''
    $('target').value = op === 'reuse' && agent(j.aid)?.enabled && !agent(j.aid)?.blocked ? j.aid : target()
    route()
    $('task').focus()
    return
  }
  if (op === 'quote_version') {
    const version = j.quoteVersion
    const items = JSON.parse(j.answer).lines.map(({ sku, quantity }) => ({ sku, quantity }))
    modal('<h2>Черновик предложения</h2><p id="version-label">Версия ' + esc(version.slice(0,8)) + (j.quoteApproval ? ' · согласована' : ' · на проверке') + '</p><pre>' + esc(j.answer) +
      '</pre><button type="button" class="lime" id="approve-quote">Согласовать эту версию</button>' +
      '<form id="revise-quote"><label for="quote-items">Позиции и количество (JSON)</label>' +
      '<textarea id="quote-items" required>' + esc(JSON.stringify(items, null, 2)) +
      '</textarea><button type="submit">Сохранить новую версию</button></form>')
    const input = $('quote-items')
    const initial = input.value
    const approve = $('approve-quote')
    const save = $('revise-quote').querySelector('button')
    input.oninput = () => {
      approve.disabled = !!j.quoteApproval || input.value !== initial
    }
    input.oninput()
    const change = async op => {
      approve.disabled = save.disabled = input.disabled = true
      try {
        let items
        if (op === 'quote_revise') {
          try { items = JSON.parse(input.value) }
          catch { throw Error('Проверьте синтаксис JSON в списке позиций') }
        }
        await act({ op, id, version, items })
        if (input.isConnected) dialog.close()
      } catch (reason) {
        if (input.isConnected) {
          input.disabled = save.disabled = false
          input.oninput()
          error(reason)
        }
      }
    }
    approve.onclick = () => change('quote_approve')
    $('revise-quote').onsubmit = event => {
      event.preventDefault()
      return change('quote_revise')
    }
    return
  }
  if (op === 'approve' || op === 'show') {
    const allowance = checkAllowance(j)
    const backup = groqBackup(j)
    modal(
      '<h2>' +
        esc(j.name) +
        '</h2><p>' +
        esc(j.endpoint || j.on || j.kind) +
        ' · ' +
        esc(j.model) +
        '</p><pre>' +
        esc(j.prompt) +
        '</pre><pre>' +
        esc(j.answer) +
        '</pre>' +
          (op === 'show' ? stageHistory(j) : '') +
          (j.primaryFailure ? '<p>Сбой ' + esc(j.primaryFailure.cause) + ' · ' +
            (j.executedModel ? 'резервная модель ' + esc(j.executedModel) : 'резерв не запущен') + '</p>' : '') +
          (op === 'approve'
          ? '<p class="bad">Проверьте текст, квоту и разрешения. ' +
            (j.kind === 'Codex'
              ? 'Codex CLI получит доступ к ' +
                esc(s.project) +
                (s.write ? ' с правом записи.' : ' для чтения.')
              : 'Провайдер может тарифицировать запрос.') +
            '</p>' +
              (allowance.error ? '<p class="bad">' + esc(allowance.error) + '</p>'
                : (allowance.notice ? '<p>' + esc(allowance.notice) + '</p>' : '') +
                  button('confirm', id, 'Разрешить один вызов', 'lime') +
                  (backup ? button('confirm-backup', id, 'До двух вызовов · при сбое ' + backup) : ''))
          : ''),
    )
    return
  }
  if (op === 'confirm-backup') await act({op:'approve', id, fallbackModel:groqBackup(j)})
  else await act({ op: op === 'confirm' ? 'approve' : op, id })
  if (dialog.open) dialog.close()
})
function modelRoute(job) {
  const primary = esc(job.model)
  return job.executedModel && job.executedModel !== job.model
    ? primary + ' → резерв ' + esc(job.executedModel)
    : primary
}

function groqBackup(job) {
  if (job?.kind !== 'Groq' || job.confidential) return
  if (job.model === 'openai/gpt-oss-20b') return 'openai/gpt-oss-120b'
  if (job.model === 'openai/gpt-oss-120b') return 'openai/gpt-oss-20b'
}
if (key) refresh()
else login()
setInterval(() => {
  if (key && !$('auth')) refresh()
}, 1600)

async function projectRequest(data) {
  const response = await fetch('/projects', {
    method: data ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: data ? JSON.stringify(data) : undefined,
  })
  const value = await response.json()
  if (!response.ok) throw Error(value.error || 'Менеджер проектов доступен на TITAN по адресу 127.0.0.1')
  return value
}
$('projects').onclick = async () => {
  if (s.managerPort) { location.assign('http://127.0.0.1:' + s.managerPort); return }
  const projects = await projectRequest()
  modal('<h2>Проекты</h2><ul class="project-list">' + projects.map(project =>
    '<li><div><strong>' + esc(project.id) + '</strong><br><small>' + esc(project.folder) +
    '</small></div><button type="button" data-project="' + esc(project.id) + '">Открыть</button></li>'
  ).join('') + '</ul><form id="new-project"><h3>Создать проект</h3>' +
    '<label>Идентификатор <input name="id" required pattern="[a-z0-9][a-z0-9_-]{0,47}"></label>' +
    '<label>Путь к папке <input name="folder" required></label>' +
    '<label>Порт <input name="port" type="number" min="1024" max="65535" value="41801" required></label>' +
    '<button class="lime">Создать и открыть</button></form>')
  const open = async (data, button) => {
    button.disabled = true
    try { location.assign((await projectRequest(data)).url) }
    catch (e) { error(e); button.disabled = false }
  }
  document.querySelectorAll('[data-project]').forEach(button => {
    button.onclick = () => open({ id: button.dataset.project }, button)
  })
  $('new-project').onsubmit = event => {
    event.preventDefault()
    return open(Object.fromEntries(new FormData(event.currentTarget)), event.submitter)
  }
}
