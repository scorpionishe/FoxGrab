// Панель кнопки: пока идут загрузки, клик по кнопке открывает её вместо скачивания.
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

// Кнопка "Скачать" — для страницы активной вкладки; скачивание той же страницы
// в том же режиме уже идёт — кнопка неактивна, а на паузе — продолжает его.
function renderDownload({page, mode, current}) {
  const button = $('download');
  const {title} = MODES[mode];
  button.style.setProperty('--mode-bg', `var(--${mode}-bg)`);
  button.disabled = !page || Boolean(current && !current.paused);
  button.textContent = !page ? 'На этой странице нечего скачивать'
    : !current ? `Скачать · ${title}`
    : current.paused ? `Продолжить · ${title}`
    : 'Эта страница уже скачивается';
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
      button.title = MODES[key].hint;
      button.style.setProperty('--mode', `var(--${key}-fg)`);
      const img = el('img');
      img.src = iconPath(key);
      img.alt = '';
      button.append(img, MODES[key].title);
      button.addEventListener('click', () => send('mode', {mode: key}));
      return button;
    }));
  }
  for (const button of box.children) button.classList.toggle('on', button.dataset.mode === chosen);
}

// Строки загрузок живут между обновлениями: иначе каждый процент сбрасывал бы подтверждение отмены.
const rows = new Map(); // id → li

function renderJobs(list) {
  const ids = new Set(list.map(job => job.id));
  for (const [id, li] of rows) {
    if (ids.has(id)) continue;
    li.remove();
    rows.delete(id);
  }
  const ul = $('jobs');
  list.forEach((job, i) => {
    const li = rows.get(job.id) ?? createRow(job);
    updateRow(li, job);
    if (ul.children[i] !== li) ul.insertBefore(li, ul.children[i] ?? null);
  });
}

function createRow({id, mode}) {
  const li = el('li', 'job');
  li.style.setProperty('--mode', `var(--${mode}-fg)`);
  const bar = el('div', 'bar');
  bar.append(el('i'));
  const meter = el('div', 'meter');
  meter.append(bar, el('span', 'status'));
  const toggle = el('button', 'act toggle');
  toggle.addEventListener('click', () => send(li.classList.contains('paused') ? 'resume' : 'pause', {id}));
  const cancel = el('button', 'act cancel');
  cancel.title = 'Отменить и удалить недокачанное';
  cancel.append(icon('cancel'));
  cancel.addEventListener('click', () => confirmCancel(cancel, id));
  li.append(el('span', 'title'), meter, toggle, cancel);
  rows.set(id, li);
  return li;
}

function updateRow(li, {title, pct, started, paused, own}) {
  li.classList.toggle('paused', paused);
  li.classList.toggle('own', own);
  const name = li.querySelector('.title');
  name.textContent = title;
  name.title = title;
  li.querySelector('.bar i').style.width = `${pct ?? 0}%`;
  li.querySelector('.status').textContent = paused ? (pct == null ? 'пауза' : `пауза · ${pct}%`)
    : !started ? 'запуск…'
    : pct == null ? '…' : `${pct}%`;
  const toggle = li.querySelector('.toggle');
  const action = paused ? 'resume' : 'pause';
  if (toggle.dataset.action !== action) {
    toggle.dataset.action = action;
    toggle.replaceChildren(icon(action));
  }
  toggle.title = paused ? 'Продолжить' : 'Пауза';
  // Пауза — только у загрузки, которую помощник уже принял.
  toggle.disabled = !paused && !started;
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

port.onMessage.addListener(state => {
  renderDownload(state);
  renderModes(state);
  renderJobs(state.jobs);
  $('dir').textContent = state.dir;
  $('dir').title = state.dir;
});

browser.tabs.query({active: true, currentWindow: true}).then(([tab]) => send('hello', {tabId: tab.id}));

$('download').addEventListener('click', () => send('download'));
$('open-dir').addEventListener('click', () => {
  send('open-dir');
  window.close();
});
$('options').addEventListener('click', () => {
  send('options');
  window.close();
});
