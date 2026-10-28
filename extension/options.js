const $ = selector => document.querySelector(selector);

function setStatus(el, text, kind = '') {
  el.textContent = text;
  el.classList.remove('ok', 'err');
  if (kind) el.classList.add(kind);
}

// Карточки режимов: иконка, название, подсказка; выбранная — в рамке цвета режима.
// Режимы сайтов (Mixcloud, Bandcamp) не выбираются — включаются сами, поэтому их здесь нет.
function renderModes(current) {
  const list = $('#modes');
  for (const [key, m] of Object.entries(MODES)) {
    if (m.site) continue;
    const label = document.createElement('label');
    label.className = 'mode';
    label.style.setProperty('--mode-fg', `var(--${key}-fg)`);
    const input = Object.assign(document.createElement('input'), {
      type: 'radio', name: 'mode', value: key, checked: key === current,
    });
    input.addEventListener('change', () => browser.storage.local.set({mode: key}));
    const icon = Object.assign(document.createElement('img'), {src: iconPath(key), alt: ''});
    const text = document.createElement('span');
    const title = Object.assign(document.createElement('b'), {textContent: m.title});
    const hint = Object.assign(document.createElement('small'), {textContent: m.hint});
    text.append(title, hint);
    label.append(input, icon, text);
    list.append(label);
  }
}

async function saveDir(event) {
  event.preventDefault();
  const input = $('#dir');
  const button = $('#dir-form button');
  const status = $('#dir-status');
  const dir = input.value.trim() || DEFAULTS.dir;
  // Первая проверка ждёт запуска помощника: пока она идёт, видно, что дело идёт, а повторно не отправить.
  button.disabled = true;
  setStatus(status, 'Проверяю…');
  try {
    const {path} = await browser.runtime.sendMessage({cmd: 'check_dir', dir});
    await browser.storage.local.set({dir});
    input.value = dir;
    setStatus(status, `Сохранено: ${path}`, 'ok');
  } catch (e) {
    setStatus(status, e.message, 'err');
  } finally {
    button.disabled = false;
  }
}

const ICONS = {ok: 'M3.5 8.5l3 3 6-7', err: 'M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0zM8 4.8v3.8M8 10.9v.1'};

// Карточка помощника: checking — проверка идёт, ok — работает, err — не отвечает или не хватает программ.
function setHost(state, title, detail = '') {
  $('#host').className = `host ${state}`;
  $('#host-icon').setAttribute('d', ICONS[state] ?? '');
  $('#host-title').textContent = title;
  $('#host-detail').textContent = detail;
}

// Программы, которые помощнику нужны из brew: yt-dlp без них не склеит видео (ffmpeg) и не пройдёт
// проверку YouTube (deno). null — программы нет; поля нет вовсе — старый помощник, о ней он не знает.
const TOOLS = [['ytdlp', 'yt-dlp'], ['ffmpeg', 'ffmpeg'], ['deno', 'deno'], ['python', 'Python']];

async function ping() {
  const button = $('#ping');
  button.disabled = true;
  setHost('checking', 'Проверяю помощника…');
  try {
    const reply = await browser.runtime.sendMessage({cmd: 'ping'});
    const known = TOOLS.filter(([key]) => reply[key] !== undefined);
    const missing = known.filter(([key]) => reply[key] === null).map(([, name]) => name);
    const versions = known.map(([key, name]) => reply[key] === null ? `${name} нет` : `${name} ${reply[key]}`).join(' · ');
    if (missing.length) setHost('err', `Не хватает программ: brew install ${missing.join(' ')}`, versions);
    else setHost('ok', 'Помощник работает', versions);
  } catch (e) {
    setHost('err', 'Помощник не отвечает', e.message);
  } finally {
    button.disabled = false;
  }
}

async function openLog() {
  try {
    await browser.runtime.sendMessage({cmd: 'open-log'});
  } catch (e) {
    setHost('err', 'Журнал не открылся', e.message);
  }
}

async function init() {
  const {mode, dir} = await getSettings();
  renderModes(mode);
  $('#dir').value = dir;
  $('#dir-form').addEventListener('submit', saveDir);
  $('#ping').addEventListener('click', ping);
  $('#open-log').addEventListener('click', openLog);
  // Режим могли сменить из меню кнопки, пока страница открыта.
  browser.storage.onChanged.addListener(changes => {
    const input = changes.mode && document.querySelector(`input[value="${changes.mode.newValue}"]`);
    if (input) input.checked = true;
  });
  ping();
}

init();
