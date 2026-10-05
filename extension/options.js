const $ = selector => document.querySelector(selector);

function setStatus(el, text, kind) {
  el.textContent = text;
  el.classList.remove('ok', 'err');
  el.classList.add(kind);
}

function renderModes(current) {
  const list = $('#modes');
  for (const [key, m] of Object.entries(MODES)) {
    const label = document.createElement('label');
    label.className = m.site ? 'mode auto' : 'mode';
    const input = Object.assign(document.createElement('input'), {
      type: 'radio', name: 'mode', value: key, checked: key === current, disabled: Boolean(m.site),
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
  const dir = $('#dir').value.trim() || DEFAULTS.dir;
  const status = $('#dir-status');
  try {
    const {path} = await browser.runtime.sendMessage({cmd: 'check_dir', dir});
    await browser.storage.local.set({dir});
    setStatus(status, `Сохранено: ${path}`, 'ok');
  } catch (e) {
    setStatus(status, e.message, 'err');
  }
}

async function ping() {
  const status = $('#host-status');
  try {
    const {ytdlp} = await browser.runtime.sendMessage({cmd: 'ping'});
    setStatus(status, `Помощник работает, yt-dlp ${ytdlp}`, 'ok');
  } catch (e) {
    setStatus(status, `Помощник: ${e.message}`, 'err');
  }
}

async function init() {
  const {mode, dir} = await getSettings();
  renderModes(mode);
  $('#dir').value = dir;
  $('#dir-form').addEventListener('submit', saveDir);
  // Режим могли сменить из меню кнопки, пока страница открыта.
  browser.storage.onChanged.addListener(changes => {
    if (changes.mode) document.querySelector(`input[value="${changes.mode.newValue}"]`).checked = true;
  });
  ping();
}

init();
