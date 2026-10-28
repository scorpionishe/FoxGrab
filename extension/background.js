// Фон: клик по кнопке → помощник (native messaging) → yt-dlp.
// Пока порт к помощнику открыт, Firefox не усыпляет фоновую страницу,
// поэтому состояние загрузок держим просто в памяти.
// Пока есть загрузки, клик по кнопке вместо скачивания открывает панель (popup.html) управления ими.

let port = null;
let seq = 0;
let idleTimer = null;
const pending = new Map(); // reqId → {resolve, reject}
const jobs = new Map(); // id → {url, mode, title, dir, tabId, started, paused, ...поля PROGRESS_FIELDS}
const popups = new Map(); // порт открытой панели → вкладка, для которой она открыта

// Диагностика: строки уходят в журнал помощника (~/Library/Logs/FoxGrab/host.log)
// вместе с ближайшей командой — так видно сбои, которые случились до или без помощника.
const trace = [];
function log(text) {
  trace.push(`${new Date().toISOString()} ${text}`);
  if (trace.length > 50) trace.shift();
}

const OTHERS_COLOR = '#6b6875'; // бейдж "↓N" на вкладках без своих загрузок

function hostError(error) {
  if (!error) return 'помощник завершился';
  if (/No such native application/i.test(error.message)) return 'помощник не установлен: запусти install.sh';
  return error.message;
}

function connect() {
  if (port) return port;
  log('новый порт');
  const p = browser.runtime.connectNative(HOST);
  p.answered = false;
  p.onMessage.addListener(msg => {
    p.answered = true;
    onHostMessage(msg);
  });
  p.onDisconnect.addListener(() => {
    port = null;
    const reason = hostError(p.error);
    log(`порт закрыт: ${p.error?.message ?? 'без ошибки'}; загрузок ${jobs.size}, запросов ${pending.size}`);
    // Помощник на этом порту не ответил ни разу — значит, и команд не выполнил: request повторит их на новом.
    for (const {reject} of pending.values()) reject(Object.assign(new Error(reason), {unanswered: !p.answered}));
    pending.clear();
    // Принятые помощником загрузки остановлены вместе с ним, а загрузкам на паузе помощник не нужен
    // до "Продолжить". Но порт держит фон живым: без него фон уснёт и забудет их. Поэтому, если упал
    // работавший помощник, поднимаем новый. Помощник, не ответивший ни разу, не перезапускаем — неисправный
    // крутился бы так по кругу; тогда загрузка на паузе может забыться, недокачанное докачает повторный клик.
    for (const [id, job] of jobs) {
      if (!job.started) continue;
      jobs.delete(id);
      notify('Не скачалось', `${job.title}\n${reason}`);
    }
    if (p.answered && [...jobs.values()].some(job => job.paused)) connect();
    refresh();
  });
  port = p;
  return port;
}

function post(cmd, data) {
  clearTimeout(idleTimer);
  const reqId = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(reqId, {resolve, reject});
    connect().postMessage({...data, cmd, reqId, trace: trace.splice(0)});
  });
}

// connectNative после простоя иногда падает сразу, помощник даже не стартует ("An unexpected error occurred").
// Такой отказ повторяем один раз на новом порту — для любой команды, не только загрузки.
async function request(cmd, data = {}) {
  try {
    return await post(cmd, data);
  } catch (e) {
    if (!e.unanswered) throw e;
    log(`${cmd}: порт упал до ответа помощника, повтор`);
    return post(cmd, data);
  }
}

// Без загрузок порт закрываем: помощник завершится, а фон сможет уснуть.
// Загрузки на паузе порт держат: уснув, фон забыл бы их, а недокачанное осталось бы в кэше помощника.
function scheduleIdle() {
  clearTimeout(idleTimer);
  if (!port || jobs.size || pending.size) return;
  idleTimer = setTimeout(() => {
    port?.disconnect();
    port = null;
  }, 10000);
}

function onHostMessage(msg) {
  if (msg.reply) {
    const req = pending.get(msg.reply);
    pending.delete(msg.reply);
    if (req) msg.ok ? req.resolve(msg) : req.reject(new Error(msg.error));
  } else if (msg.event) {
    onJobEvent(msg);
  }
  scheduleIdle();
}

function onJobEvent(msg) {
  const {event, job: id, file, error} = msg;
  const job = jobs.get(id);
  if (!job) return;
  if (event === 'progress') {
    for (const key of PROGRESS_FIELDS) job[key] = msg[key] ?? null;
  } else {
    jobs.delete(id);
    if (event === 'done') notify('Скачано', file.split('/').pop(), `reveal:${file}`);
    else notify('Не скачалось', `${job.title}\n${error}`);
  }
  refresh();
}

// Кнопка показывает активную вкладку каждого окна. Значения ставим на окно, а не на вкладку:
// значения вкладки Firefox сбрасывает при переходе на другую страницу.
// Пересчёты идут по одному, а пришедшие за время пересчёта сливаются в один следующий.
let refreshing = null;
let refreshAgain = false;

function refresh() {
  if (refreshing) {
    refreshAgain = true;
    return;
  }
  refreshing = refreshWindows()
    .catch(e => console.error('FoxGrab: кнопка не обновилась', e))
    .finally(() => {
      refreshing = null;
      if (refreshAgain) {
        refreshAgain = false;
        refresh();
      }
    });
}

async function refreshWindows() {
  const settings = await getSettings();
  const tabs = await browser.tabs.query({active: true});
  await Promise.all([
    // Без загрузок панели нет и клик доходит до onClicked — скачивание одним кликом.
    browser.action.setPopup({popup: jobs.size ? 'popup.html' : ''}),
    ...tabs.map(tab => showTab(tab, settings)),
    ...[...popups].map(([p, tabId]) => sendState(p, tabId, settings)),
  ]);
}

const progress = job => (job.paused ? '⏸ ' : '') + progressText(job);

// Загрузки для подсказки и панели: начатые на вкладке сверху.
function jobsFor(tabId) {
  const all = [...jobs];
  return [...all.filter(([, job]) => job.tabId === tabId), ...all.filter(([, job]) => job.tabId !== tabId)];
}

// Бейдж: прогресс загрузки, начатой на этой вкладке (2 символа: без "%" и не больше 99 —
// 100% yt-dlp отдаёт до склейки и конвертации), "II" — она на паузе; на других вкладках — "↓<число загрузок>".
// Подсказка: режим и папка, ниже — полный прогресс всех загрузок, свои сверху.
async function showTab(tab, {mode: chosen, dir}) {
  const {id: tabId, windowId, url} = tab;
  const own = [...jobs.values()].filter(job => job.tabId === tabId);
  const others = [...jobs.values()].filter(job => job.tabId !== tabId);
  const mode = modeFor(url, chosen);

  let text = '';
  let color = OTHERS_COLOR;
  if (own.length) {
    const last = own.at(-1);
    text = last.paused ? 'II' : last.pct == null ? '…' : String(Math.min(last.pct, 99));
    color = MODES[last.mode].badge;
  } else if (others.length) {
    text = `↓${others.length}`;
  }

  const head = isPage(url) ? `FoxGrab: ${MODES[mode].title} → ${dir}` : 'FoxGrab: на этой странице нечего скачивать';
  const lines = jobsFor(tabId).map(([, job]) => `${progress(job)} · ${job.title}`);
  await Promise.all([
    browser.action.setIcon({windowId, path: iconPath(mode)}),
    browser.action.setBadgeText({windowId, text}),
    browser.action.setBadgeBackgroundColor({windowId, color}),
    browser.action.setTitle({windowId, title: [head, ...lines].join('\n')}),
    // На служебной странице скачивать нечего, но панель загрузок открываться должна.
    isPage(url) || jobs.size ? browser.action.enable(tabId) : browser.action.disable(tabId),
  ]);
}

function notify(title, message, id) {
  const options = {type: 'basic', title, message};
  id ? browser.notifications.create(id, options) : browser.notifications.create(options);
}

// "(3) Название - YouTube" → "Название": для уведомлений и панели, имя файла даёт yt-dlp.
function cleanTitle(title = '') {
  return title.replace(/^\(\d+\)\s*/, '').replace(/\s+[-|–]\s+(YouTube|Mixcloud)$/i, '').trim();
}

async function startDownload(tab) {
  const {mode: chosen, dir} = await getSettings();
  const url = tab.url || '';
  if (!isPage(url)) {
    notify('Нечего скачивать', 'На этой вкладке нет страницы с видео или звуком.');
    return;
  }
  const mode = modeFor(url, chosen);
  for (const [id, job] of jobs) {
    if (job.url !== url || job.mode !== mode) continue;
    if (job.paused) resume(id);
    else notify('Уже скачивается', `${job.title}\nПауза и отмена — в панели по клику на кнопку`);
    return;
  }
  const id = crypto.randomUUID();
  const title = cleanTitle(tab.title) || url;
  jobs.set(id, {url, mode, title, dir, pct: null, tabId: tab.id, started: false, paused: false});
  log(`клик: ${mode} ${url} → ${id}`);
  run(id);
}

// Запуск и продолжение после паузы: недокачанное yt-dlp берёт из своей временной папки.
async function run(id) {
  refresh();
  const job = jobs.get(id);
  // После паузы этап и ETA прошлого запуска уже неверны; процент и байты остаются до первого события.
  Object.assign(job, {stage: null, eta: null});
  try {
    await request('download', {job: id, mode: job.mode, url: job.url, dir: job.dir});
    job.started = true;
    refresh(); // пауза доступна сразу, а не с первого процента
  } catch (e) {
    log(`${id}: не запустилась: ${e.message}`);
    if (!jobs.delete(id)) return; // отменили, пока запускалась
    refresh();
    notify('Не запустилось', `${job.title}\n${e.message}`);
    scheduleIdle();
  }
}

// Пауза останавливает yt-dlp, недокачанное остаётся у помощника; "Продолжить" запускает его снова.
async function pause(id) {
  const job = jobs.get(id);
  if (!job?.started) return;
  Object.assign(job, {started: false, paused: true});
  log(`${id}: пауза`);
  refresh();
  // Ошибка значит, что порт упал, а с ним помощник остановил и эту загрузку.
  await request('pause', {job: id}).catch(e => log(`${id}: пауза: ${e.message}`));
}

function resume(id) {
  const job = jobs.get(id);
  if (!job?.paused) return;
  job.paused = false;
  log(`${id}: продолжить`);
  run(id);
}

// Отмена: помощник останавливает yt-dlp и удаляет недокачанное. Команды порт доставляет по порядку,
// поэтому отмена ещё не принятой загрузки дойдёт до помощника после её запуска.
function cancel(id) {
  const job = jobs.get(id);
  if (!job) return;
  jobs.delete(id);
  log(`${id}: отмена`);
  refresh();
  request('cancel', {job: id, mode: job.mode, url: job.url}).catch(e => log(`${id}: отмена: ${e.message}`));
}

async function syncMenus() {
  const {mode} = await getSettings();
  for (const [key, m] of Object.entries(MODES)) {
    if (!m.site) browser.menus.update(`mode:${key}`, {checked: key === mode}).catch(() => {});
  }
}

// Меню по правому клику на кнопке: быстрая смена режима и папка.
// На сайте со своим режимом (Mixcloud, Bandcamp) вместо выбора — его режим, выбрать другой там нельзя.
async function buildMenus() {
  await browser.menus.removeAll();
  const {mode} = await getSettings();
  // Пункт сайта — флажок, а не радио: соседние радио Firefox считает одной группой
  // и отметка сайта сняла бы отметку выбранного режима.
  for (const [key, m] of Object.entries(MODES)) {
    const item = m.site
      ? {id: `site:${key}`, type: 'checkbox', title: m.title, checked: true, enabled: false, visible: false}
      : {id: `mode:${key}`, type: 'radio', title: m.title, checked: key === mode};
    browser.menus.create({...item, contexts: ['action']});
  }
  browser.menus.create({id: 'sep', type: 'separator', contexts: ['action']});
  browser.menus.create({id: 'open-dir', title: 'Открыть папку', contexts: ['action']});
}

browser.menus.onShown.addListener(async (info, tab) => {
  if (!info.contexts.includes('action')) return;
  const site = siteMode(tab?.url);
  await Promise.all(Object.entries(MODES).map(([key, m]) => m.site
    ? browser.menus.update(`site:${key}`, {visible: key === site})
    : browser.menus.update(`mode:${key}`, {visible: !site})));
  browser.menus.refresh();
});

// После обновления Firefox приходят и onInstalled, и onStartup: меню строим один раз за жизнь фона,
// иначе вторая сборка падает на занятых id.
let initDone = null;
function init() {
  initDone ??= Promise.all([buildMenus(), browser.action.setBadgeTextColor({color: '#ffffff'})]);
  refresh();
}

browser.runtime.onInstalled.addListener(init);
browser.runtime.onStartup.addListener(init);

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  syncMenus();
  refresh();
});

browser.tabs.onActivated.addListener(refresh);
browser.tabs.onUpdated.addListener((tabId, changes, tab) => {
  if (tab.active) refresh();
}, {properties: ['url', 'status']});

browser.action.onClicked.addListener(startDownload);

async function openDir() {
  const {dir} = await getSettings();
  request('open', {dir}).catch(e => notify('Папка не открылась', e.message));
}

browser.menus.onClicked.addListener(info => {
  const id = String(info.menuItemId);
  if (id.startsWith('mode:')) browser.storage.local.set({mode: id.slice(5)});
  else if (id === 'open-dir') openDir();
});

// Панель: при открытии называет свою вкладку, дальше фон шлёт ей состояние при каждом изменении,
// а она ему — команды. Порт закрывается вместе с панелью.
function sendState(p, tabId, settings) {
  return panelState(tabId, settings)
    .then(state => p.postMessage(state))
    .catch(e => log(`панель: ${e.message}`));
}

// Домен без www для шапки панели; у служебной страницы — пусто.
const hostOf = url => isPage(url) ? new URL(url).hostname.replace(/^www\./, '') : '';

async function panelState(tabId, {mode: chosen, dir}) {
  const tab = await browser.tabs.get(tabId).catch(() => null);
  const url = tab?.url || '';
  const mode = modeFor(url, chosen);
  const current = [...jobs].find(([, job]) => job.url === url && job.mode === mode);
  return {
    page: isPage(url),
    title: cleanTitle(tab?.title),
    host: hostOf(url),
    // Значок сайта: только http(s) и data:, служебные адреса (chrome:, moz-extension:) панели не показать.
    favicon: /^(https?|data):/.test(tab?.favIconUrl ?? '') ? tab.favIconUrl : null,
    mode,
    chosen,
    site: siteMode(url) ?? null,
    dir,
    current: current ? {id: current[0], paused: current[1].paused} : null,
    jobs: jobsFor(tabId).map(([id, job]) => ({
      id, title: job.title, mode: job.mode, ...Object.fromEntries(PROGRESS_FIELDS.map(key => [key, job[key] ?? null])),
      started: job.started, paused: job.paused, own: job.tabId === tabId,
    })),
  };
}

async function onPanelMessage(p, {cmd, tabId, id, mode}) {
  if (cmd === 'hello') {
    popups.set(p, tabId);
    sendState(p, tabId, await getSettings());
  } else if (cmd === 'download') {
    const tab = await browser.tabs.get(popups.get(p)).catch(() => null);
    if (tab) startDownload(tab);
  } else if (cmd === 'pause') {
    pause(id);
  } else if (cmd === 'resume') {
    resume(id);
  } else if (cmd === 'cancel') {
    cancel(id);
  } else if (cmd === 'mode' && MODES[mode] && !MODES[mode].site) {
    browser.storage.local.set({mode});
  } else if (cmd === 'open-dir') {
    openDir();
  } else if (cmd === 'options') {
    browser.runtime.openOptionsPage();
  }
}

browser.runtime.onConnect.addListener(p => {
  if (p.name !== 'popup') return;
  p.onMessage.addListener(msg => onPanelMessage(p, msg));
  p.onDisconnect.addListener(() => popups.delete(p));
});

browser.notifications.onClicked.addListener(id => {
  if (id.startsWith('reveal:')) {
    request('reveal', {path: id.slice(7)}).catch(e => notify('Файл не найден', e.message));
  }
  browser.notifications.clear(id);
});

// Страница настроек ходит к помощнику через фон, чтобы порт был один.
browser.runtime.onMessage.addListener(msg => {
  if (msg?.cmd === 'ping' || msg?.cmd === 'check_dir') return request(msg.cmd, msg);
});

// Фон просыпается и без onStartup (событие после выгрузки). Панель, назначенная кнопке, переживает
// выгрузку, а загрузки в памяти — нет: пересчитываем кнопку по тому, что есть сейчас.
refresh();
