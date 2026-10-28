// Панель кнопки: пока идут загрузки или есть непросмотренные ошибки, клик по кнопке открывает её вместо скачивания.
// Состояние присылает фон при каждом изменении, команды уходят в фон по тому же порту.
// Названия загрузок — заголовки чужих страниц, поэтому только textContent, не innerHTML.

const port = browser.runtime.connect({name: 'popup'});
const send = (cmd, data = {}) => port.postMessage({cmd, ...data});
const $ = id => document.getElementById(id);

const SVG = 'http://www.w3.org/2000/svg';
const PATHS = {
  pause: 'M3 2h3.5v12H3zM9.5 2H13v12H9.5z',
  resume: 'M4 2v12l10-6z',
  cancel: 'M3.3 2.2 8 6.9l4.7-4.7 1.1 1.1L9.1 8l4.7 4.7-1.1 1.1L8 9.1l-4.7 4.7-1.1-1.1L6.9 8 2.2 3.3z',
  // Контурные — у карточки ошибки.
  error: 'M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0zM8 4.8v3.8M8 10.9v.1',
  retry: 'M13 8a5 5 0 1 1-1.5-3.6M13 2.5v3h-3',
  find: 'M11 7A4 4 0 1 1 3 7a4 4 0 0 1 8 0zM10 10l3.5 3.5',
};

function icon(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', PATHS[name]);
  svg.append(path);
  return svg;
}

function el(tag, className = '') {
  const node = document.createElement(tag);
  node.className = className;
  if (tag === 'button') node.type = 'button';
  return node;
}

// Шапка: значок сайта, заголовок и домен вкладки. Значок перезагружается, только когда он сменился:
// состояние приходит на каждый процент.
function renderPage({page, title, host, favicon, site}) {
  const name = $('page-title');
  name.textContent = title || host || (page ? '' : 'Служебная страница');
  name.title = name.textContent;
  $('page-host').textContent = site ? `${host} · режим сайта` : host;
  const img = $('favicon');
  if (img.dataset.src === (favicon ?? '')) return;
  img.dataset.src = favicon ?? '';
  img.hidden = !favicon;
  if (favicon) img.src = favicon;
  else img.removeAttribute('src');
}

// Битый значок — глобус вместо него.
$('favicon').addEventListener('error', () => { $('favicon').hidden = true; });

// Кнопка "Скачать" — для страницы активной вкладки; скачивание той же страницы
// в том же режиме уже идёт — кнопка неактивна, а на паузе — продолжает его.
// На сайте со своим режимом — "Скачать с Mixcloud", иначе "Скачать · Видео".
function renderDownload({page, mode, site, current}) {
  const button = $('download');
  const {title, note} = MODES[mode];
  button.style.setProperty('--mode-bg', `var(--${mode}-bg)`);
  button.disabled = !page || Boolean(current && !current.paused);
  $('download-label').textContent = !page ? 'На этой странице нечего скачивать'
    : !current ? (site ? `Скачать с ${title}` : `Скачать · ${title}`)
    : current.paused ? `Продолжить · ${title}`
    : 'Эта страница уже скачивается';
  $('note').textContent = page ? note : '';
}

// Режимы на выбор; на сайте со своим режимом (Mixcloud, Bandcamp) выбирать нечего — ряда нет,
// режим виден на кнопке "Скачать". Кнопки пересоздаются, только когда меняется их набор:
// состояние приходит на каждый процент.
function renderModes({chosen, site}) {
  const keys = site ? [] : Object.keys(MODES).filter(key => !MODES[key].site);
  const box = $('modes');
  if (box.dataset.keys !== keys.join()) {
    box.dataset.keys = keys.join();
    box.replaceChildren(...keys.map(key => {
      const button = el('button', 'mode');
      button.dataset.mode = key;
      button.setAttribute('role', 'radio');
      button.title = MODES[key].hint;
      const img = el('img');
      img.src = iconPath(key);
      img.alt = '';
      button.append(img, MODES[key].title);
      button.addEventListener('click', () => send('mode', {mode: key}));
      button.addEventListener('keydown', event => moveMode(event, key, keys));
      return button;
    }));
  }
  // Как у радиокнопок: в порядке Tab только выбранный сегмент, остальные — стрелками.
  for (const button of box.children) {
    const on = button.dataset.mode === chosen;
    button.setAttribute('aria-checked', String(on));
    button.tabIndex = on ? 0 : -1;
  }
}

// Стрелки выбирают соседний режим и переводят на него фокус, по кругу.
function moveMode(event, key, keys) {
  const step = {ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1}[event.key];
  if (!step) return;
  event.preventDefault();
  const next = keys[(keys.indexOf(key) + step + keys.length) % keys.length];
  send('mode', {mode: next});
  $('modes').querySelector(`[data-mode="${next}"]`).focus();
}

// Строки загрузок живут между обновлениями: иначе каждый процент сбрасывал бы подтверждение отмены.
// Загрузка, ставшая ошибкой, сохраняет id, но её строка заменяется карточкой.
const rows = new Map(); // id → li

function renderJobs(list) {
  const byId = new Map(list.map(job => [job.id, job]));
  for (const [id, li] of rows) {
    const job = byId.get(id);
    if (job && li.classList.contains('failed') === (job.state === 'error')) continue;
    li.remove();
    rows.delete(id);
  }
  $('jobs-head').textContent = list.length ? `Загрузки · ${list.length}` : 'Загрузок нет';
  const ul = $('jobs');
  list.forEach((job, i) => {
    const li = rows.get(job.id) ?? (job.state === 'error' ? createFailed(job) : createRow(job));
    if (job.state !== 'error') updateRow(li, job);
    if (ul.children[i] !== li) ul.insertBefore(li, ul.children[i] ?? null);
  });
}

// Карточка неудавшейся загрузки: название, причина, "Повторить" (тот же адрес и режим, недокачанное
// помощник возьмёт из своей временной папки), "Журнал" помощника, "Скрыть". Не меняется — только создаётся.
function createFailed({id, title, error}) {
  const li = el('li', 'failed');
  const name = el('span', 'title');
  name.textContent = title;
  name.title = title;
  const reason = el('span', 'reason');
  reason.textContent = error.charAt(0).toUpperCase() + error.slice(1);
  reason.title = reason.textContent;
  const retry = el('button', 'retry');
  retry.append(icon('retry'), 'Повторить');
  retry.addEventListener('click', () => send('retry', {id}));
  const log = el('button');
  log.textContent = 'Журнал';
  log.title = 'Журнал помощника: подробности ошибки';
  log.addEventListener('click', () => send('open-log'));
  const hide = el('button');
  hide.textContent = 'Скрыть';
  hide.addEventListener('click', () => send('dismiss', {id}));
  const actions = el('div', 'failed-actions');
  actions.append(retry, log, hide);
  const body = el('div', 'failed-body');
  body.append(name, reason, actions);
  li.append(icon('error'), body);
  rows.set(id, li);
  return li;
}

function createRow({id, mode}) {
  const li = el('li', 'job');
  li.style.setProperty('--mode', `var(--${mode}-fg)`);
  const img = el('img');
  img.src = iconPath(mode);
  img.alt = MODES[mode].title;
  const bar = el('div', 'bar');
  bar.append(el('i'));
  const body = el('div', 'job-body');
  body.append(el('span', 'title'), bar, el('span', 'status'));
  const toggle = el('button', 'act toggle');
  toggle.addEventListener('click', () => send(li.classList.contains('paused') ? 'resume' : 'pause', {id}));
  const cancel = el('button', 'act cancel');
  cancel.title = 'Отменить и удалить недокачанное';
  cancel.setAttribute('aria-label', 'Отменить');
  cancel.append(icon('cancel'));
  cancel.addEventListener('click', () => confirmCancel(cancel, id));
  li.append(img, body, toggle, cancel);
  rows.set(id, li);
  return li;
}

// Строка прогресса: "62% · 288 из 465 МБ · ещё 0:41", на паузе — "Пауза · 35% · 21 из 60 МБ",
// после скачивания — этап ("Склейка дорожек…").
function updateRow(li, job) {
  const {title, pct, started, paused, own, stage} = job;
  li.classList.toggle('paused', paused);
  li.classList.toggle('own', own);
  const name = li.querySelector('.title');
  name.textContent = title;
  name.title = title;
  li.querySelector('.bar i').style.width = `${stage && !paused ? 100 : pct ?? 0}%`;
  const status = li.querySelector('.status');
  status.textContent = paused ? (pct == null ? 'Пауза' : `Пауза · ${progressText(job)}`)
    : !started ? 'запуск…'
    : progressText(job);
  status.title = status.textContent;
  const toggle = li.querySelector('.toggle');
  const action = paused ? 'resume' : 'pause';
  if (toggle.dataset.action !== action) {
    toggle.dataset.action = action;
    toggle.replaceChildren(icon(action));
  }
  toggle.title = paused ? 'Продолжить' : 'Пауза';
  toggle.setAttribute('aria-label', toggle.title);
  // Пауза — только у загрузки, которую помощник уже принял, и не во время склейки и конвертации:
  // их yt-dlp заново не продолжит.
  toggle.disabled = !paused && (!started || Boolean(stage));
}

// "сейчас", "2 мин", "3 ч" — сколько прошло с конца загрузки.
function agoText(at) {
  const min = Math.floor((Date.now() - at) / 60000);
  return min < 1 ? 'сейчас' : min < 60 ? `${min} мин` : `${Math.floor(min / 60)} ч`;
}

// "Готово": последние файлы сессии Firefox, новые сверху. Справа — сколько прошло, при наведении и фокусе —
// "В Finder", клик показывает файл. Удалённый или перемещённый файл — серая строка с "Файл не найден".
const doneRows = new Map(); // id → li

function renderDone(list) {
  $('done').hidden = !list.length;
  const ids = new Set(list.map(item => item.id));
  for (const [id, li] of doneRows) {
    if (ids.has(id)) continue;
    li.remove();
    doneRows.delete(id);
  }
  const ul = $('done-list');
  list.forEach((item, i) => {
    const li = doneRows.get(item.id) ?? createDone(item);
    li.querySelector('.ago').textContent = agoText(item.at);
    if (li.dataset.missing !== String(item.missing)) {
      li.dataset.missing = item.missing;
      li.classList.toggle('missing', item.missing);
      li.querySelector('.hint').replaceChildren(...(item.missing ? ['Файл не найден'] : [icon('find'), 'В Finder']));
    }
    if (ul.children[i] !== li) ul.insertBefore(li, ul.children[i] ?? null);
  });
}

function createDone({id, mode, name}) {
  const li = el('li');
  const button = el('button', 'done-row');
  button.title = name;
  const img = el('img');
  img.src = iconPath(mode);
  img.alt = MODES[mode].title;
  const label = el('span', 'name');
  label.textContent = name;
  button.append(img, label, el('span', 'ago'), el('span', 'hint'));
  // Панель не закрываем: Finder заберёт фокус и закроет её сам, а не найденный файл останется серой строкой.
  button.addEventListener('click', () => send('reveal', {id}));
  li.append(button);
  doneRows.set(id, li);
  return li;
}

// Отмена удаляет недокачанное, поэтому нужен второй клик в течение 3 с.
function confirmCancel(button, id) {
  if (button.classList.contains('confirm')) {
    send('cancel', {id});
    return;
  }
  button.classList.add('confirm');
  button.replaceChildren('Удалить?');
  setTimeout(() => {
    button.classList.remove('confirm');
    button.replaceChildren(icon('cancel'));
  }, 3000);
}

// Фон выгрузился (порт панели его не удерживает) — кнопки панели больше ничего бы не делали.
port.onDisconnect.addListener(() => window.close());

let lastDone = [];

port.onMessage.addListener(state => {
  renderPage(state);
  renderDone(lastDone = state.done);
  renderDownload(state);
  renderModes(state);
  renderJobs(state.jobs);
  $('dir').textContent = state.dir;
  $('dir').title = state.dir;
});

// Без загрузок состояние не приходит — "2 мин" пересчитываем сами.
setInterval(() => renderDone(lastDone), 30000);

browser.tabs.query({active: true, currentWindow: true}).then(([tab]) => send('hello', {tabId: tab.id}));

$('download').addEventListener('click', () => send('download'));
$('clear-done').addEventListener('click', () => send('clear-done'));
$('open-dir').addEventListener('click', () => {
  send('open-dir');
  window.close();
});
$('options').addEventListener('click', () => {
  send('options');
  window.close();
});
