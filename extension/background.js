// Фон: клик по кнопке → помощник (native messaging) → yt-dlp.
// Пока порт к помощнику открыт, Firefox не усыпляет фоновую страницу,
// поэтому состояние загрузок держим просто в памяти.

let port = null;
let seq = 0;
let idleTimer = null;
const pending = new Map(); // reqId → {resolve, reject}
const jobs = new Map(); // id → {url, mode, title, dir, pct, tabId, started, paused}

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
  port = browser.runtime.connectNative(HOST);
  port.onMessage.addListener(onHostMessage);
  port.onDisconnect.addListener(p => {
    port = null;
    const reason = hostError(p.error);
    log(`порт закрыт: ${p.error?.message ?? 'без ошибки'}; загрузок ${jobs.size}, запросов ${pending.size}`);
    for (const {reject} of pending.values()) reject(new Error(reason));
    pending.clear();
    // Принятые помощником загрузки остановлены вместе с ним; непринятые разберёт run,
    // а загрузкам на паузе помощник не нужен до "Продолжить".
    for (const [id, job] of jobs) {
      if (!job.started) continue;
      jobs.delete(id);
      notify('Не скачалось', `${job.title}\n${reason}`);
    }
    refresh();
  });
  return port;
}

function request(cmd, data = {}) {
  clearTimeout(idleTimer);
  const reqId = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(reqId, {resolve, reject});
    connect().postMessage({...data, cmd, reqId, trace: trace.splice(0)});
  });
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

function onJobEvent({event, job: id, pct, file, error}) {
  const job = jobs.get(id);
  if (!job) return;
  if (event === 'progress') {
    job.pct = pct;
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
  await Promise.all(tabs.map(tab => showTab(tab, settings)));
}

const progress = job => (job.paused ? '⏸ ' : '') + (job.pct == null ? '…' : `${job.pct}%`);

// Загрузки для подсказки и меню: начатые на вкладке сверху.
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
    color = MODES[last.mode].color;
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
    isPage(url) ? browser.action.enable(tabId) : browser.action.disable(tabId),
  ]);
}

function notify(title, message, id) {
  const options = {type: 'basic', title, message};
  id ? browser.notifications.create(id, options) : browser.notifications.create(options);
}

// "(3) Название - YouTube" → "Название": только для уведомлений, имя файла даёт yt-dlp.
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
    else notify('Уже скачивается', `${job.title}\nПауза и отмена — правым кликом по кнопке`);
    return;
  }
  const id = crypto.randomUUID();
  const title = cleanTitle(tab.title) || url;
  jobs.set(id, {url, mode, title, dir, pct: null, tabId: tab.id, started: false, paused: false});
  log(`клик: ${mode} ${url} → ${id}`);
  run(id);
}

// Запуск и продолжение после паузы: недокачанное yt-dlp берёт из своей временной папки.
// Порт может упасть до ответа помощника (тогда задача им не принята) — один раз пробуем на новом порту.
async function run(id) {
  refresh();
  for (let attempt = 1; ; attempt++) {
    const job = jobs.get(id);
    if (!job) return; // отменили, пока запускалась
    try {
      await request('download', {job: id, mode: job.mode, url: job.url, dir: job.dir});
      job.started = true;
      return;
    } catch (e) {
      log(`${id}: попытка ${attempt} не удалась: ${e.message}`);
      if (attempt < 2 && !port && jobs.has(id)) continue;
      if (!jobs.delete(id)) return;
      refresh();
      notify('Не запустилось', `${job.title}\n${e.message}`);
      scheduleIdle();
      return;
    }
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
// На сайте со своим режимом (Mixcloud) вместо выбора — его режим, выбрать другой там нельзя.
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

// В меню названия обрезаем, а "&" удваиваем: одиночный Firefox считает клавишей доступа.
const menuTitle = text => (text.length > 60 ? `${text.slice(0, 59)}…` : text).replaceAll('&', '&&');

// Подменю "Загрузки": у каждой загрузки пауза или продолжение и отмена. Пересобирается при каждом показе
// вместе с "Открыть папку" (новые пункты встают в конец меню). Удаление "Загрузок" убирает и пункты
// прошлых загрузок, даже если фон с тех пор засыпал и их не помнит.
// В меню кнопки Firefox показывает 6 пунктов верхнего уровня, остальные прячет в подменю: Видео, MP3,
// Обложка, разделитель, Загрузки, Открыть папку — ровно 6.
async function buildJobMenus(tabId) {
  await Promise.all(['jobs', 'open-dir'].map(id => browser.menus.remove(id).catch(() => {})));
  const create = item => browser.menus.create({...item, contexts: ['action']});
  const list = jobsFor(tabId);
  if (list.length) {
    create({id: 'jobs', title: `Загрузки (${list.length})`});
    for (const [id, job] of list) {
      const parentId = `job:${id}`;
      create({id: parentId, parentId: 'jobs', title: menuTitle(`${progress(job)} · ${job.title}`)});
      create(job.paused
        ? {id: `resume:${id}`, parentId, title: 'Продолжить'}
        : {id: `pause:${id}`, parentId, title: 'Пауза', enabled: job.started});
      create({id: `cancel:${id}`, parentId, title: 'Отменить и удалить недокачанное'});
    }
  }
  create({id: 'open-dir', title: 'Открыть папку'});
}

browser.menus.onShown.addListener(async (info, tab) => {
  if (!info.contexts.includes('action')) return;
  const site = siteMode(tab?.url);
  await Promise.all([
    ...Object.entries(MODES).map(([key, m]) => m.site
      ? browser.menus.update(`site:${key}`, {visible: key === site})
      : browser.menus.update(`mode:${key}`, {visible: !site})),
    buildJobMenus(tab?.id),
  ]);
  browser.menus.refresh();
});

function init() {
  buildMenus();
  browser.action.setBadgeTextColor({color: '#ffffff'});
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

browser.menus.onClicked.addListener(async info => {
  const id = String(info.menuItemId);
  const [action, job] = id.split(':');
  if (action === 'mode') {
    await browser.storage.local.set({mode: job});
  } else if (action === 'pause') {
    pause(job);
  } else if (action === 'resume') {
    resume(job);
  } else if (action === 'cancel') {
    cancel(job);
  } else if (id === 'open-dir') {
    const {dir} = await getSettings();
    request('open', {dir}).catch(e => notify('Папка не открылась', e.message));
  }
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
