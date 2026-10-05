// Фон: клик по кнопке → помощник (native messaging) → yt-dlp.
// Пока порт к помощнику открыт, Firefox не усыпляет фоновую страницу,
// поэтому состояние загрузок держим просто в памяти.

let port = null;
let seq = 0;
let idleTimer = null;
const pending = new Map(); // reqId → {resolve, reject}
const jobs = new Map(); // id → {url, mode, title, pct}

function hostError(error) {
  if (!error) return 'помощник завершился';
  if (/No such native application/i.test(error.message)) return 'помощник не установлен: запусти install.sh';
  return error.message;
}

function connect() {
  if (port) return port;
  port = browser.runtime.connectNative(HOST);
  port.onMessage.addListener(onHostMessage);
  port.onDisconnect.addListener(p => {
    port = null;
    const reason = hostError(p.error);
    for (const {reject} of pending.values()) reject(new Error(reason));
    pending.clear();
    for (const job of jobs.values()) notify('Не скачалось', `${job.title}\n${reason}`);
    jobs.clear();
    updateBadge();
  });
  return port;
}

function request(cmd, data = {}) {
  clearTimeout(idleTimer);
  const reqId = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(reqId, {resolve, reject});
    connect().postMessage({...data, cmd, reqId});
  });
}

// Без загрузок порт закрываем: помощник завершится, а фон сможет уснуть.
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
  updateBadge();
}

// В бейдж влезает 2 символа: прогресс без "%" и не больше 99
// (100% yt-dlp отдаёт до склейки и конвертации, задача ещё идёт).
function updateBadge() {
  const list = [...jobs.values()];
  let text = '';
  if (list.length === 1) text = list[0].pct == null ? '…' : String(Math.min(list[0].pct, 99));
  else if (list.length > 1) text = String(list.length);
  browser.action.setBadgeText({text});
  updateTitle();
}

// Подсказка кнопки: режим и папка, ниже — полный прогресс каждой загрузки.
async function updateTitle() {
  const {mode, dir} = await getSettings();
  const lines = [...jobs.values()].map(job => `${job.pct == null ? '…' : `${job.pct}%`} · ${job.title}`);
  browser.action.setTitle({title: [`FoxGrab: ${MODES[mode].title} → ${dir}`, ...lines].join('\n')});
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
  const {mode, dir} = await getSettings();
  const url = tab.url || '';
  if (!/^https?:\/\//.test(url)) {
    notify('Нечего скачивать', 'На этой вкладке нет страницы с видео или звуком.');
    return;
  }
  for (const job of jobs.values()) {
    if (job.url === url && job.mode === mode) {
      notify('Уже скачивается', job.title);
      return;
    }
  }
  const id = crypto.randomUUID();
  const title = cleanTitle(tab.title) || url;
  jobs.set(id, {url, mode, title, pct: null});
  updateBadge();
  try {
    await request('download', {job: id, mode, url, dir});
  } catch (e) {
    // Если порт упал, onDisconnect уже убрал задачу и показал уведомление.
    if (!jobs.delete(id)) return;
    updateBadge();
    notify('Не запустилось', `${title}\n${e.message}`);
    scheduleIdle();
  }
}

async function applyMode() {
  const {mode} = await getSettings();
  const m = MODES[mode];
  browser.action.setIcon({path: iconPath(mode)});
  updateTitle();
  browser.action.setBadgeBackgroundColor({color: m.color});
  browser.action.setBadgeTextColor({color: '#ffffff'});
  for (const key of Object.keys(MODES)) {
    browser.menus.update(`mode:${key}`, {checked: key === mode}).catch(() => {});
  }
}

// Меню по правому клику на кнопке: быстрая смена режима и папка.
async function buildMenus() {
  await browser.menus.removeAll();
  const {mode} = await getSettings();
  for (const [key, m] of Object.entries(MODES)) {
    browser.menus.create({id: `mode:${key}`, type: 'radio', title: m.title, checked: key === mode, contexts: ['action']});
  }
  browser.menus.create({id: 'sep', type: 'separator', contexts: ['action']});
  browser.menus.create({id: 'open-dir', title: 'Открыть папку', contexts: ['action']});
}

function init() {
  buildMenus();
  applyMode();
}

browser.runtime.onInstalled.addListener(init);
browser.runtime.onStartup.addListener(init);

browser.storage.onChanged.addListener((changes, area) => {
  if (area === 'local') applyMode();
});

browser.action.onClicked.addListener(startDownload);

browser.menus.onClicked.addListener(async info => {
  const id = String(info.menuItemId);
  if (id.startsWith('mode:')) {
    await browser.storage.local.set({mode: id.slice(5)});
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
