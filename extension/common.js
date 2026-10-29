// Общее для фона и страницы настроек: режимы кнопки и настройки по умолчанию.

const HOST = 'foxgrab';

// site — режим своего сайта: включается сам на его страницах и вручную не выбирается.
// note — что и как сохранится, строкой под выбором режима в панели.
// badge — фон бейджа кнопки, совпадает с --<режим>-bg в tokens.css: белый текст на нём читается (≥ 4.5).
// Остальные цвета режимов — переменные --<режим>-fg / --<режим>-bg в tokens.css.
const MODES = {
  video: {title: 'Видео', hint: 'mp4 до 1080p', note: 'mp4 до 1080p, H.264 · куки Firefox', badge: '#b3261e'},
  mp3: {title: 'MP3', hint: 'звук ролика в mp3', note: 'звук ролика в mp3 · куки Firefox', badge: '#a85f00'},
  thumb: {title: 'Обложка', hint: 'превью ролика в jpg', note: 'превью ролика в jpg', badge: '#0b7a5f'},
  mixcloud: {
    title: 'Mixcloud',
    hint: 'включается сам на mixcloud.com: mp3 лучшего качества с обложкой, HOTR → "HOTR EP<номер>"',
    note: 'mp3 лучшего качества с обложкой; HOTR — «HOTR EP<номер>»',
    badge: '#4646c8',
    site: /^https?:\/\/([\w-]+\.)?mixcloud\.com\//i,
  },
  // Свои домены артистов Bandcamp с мая 2026 не поддерживает и перенаправляет на *.bandcamp.com.
  bandcamp: {
    title: 'Bandcamp',
    hint: 'включается сам на bandcamp.com: mp3 с обложкой и метаданными; альбом — целиком, в папку "Исполнитель - Альбом"',
    note: 'mp3 с обложкой и тегами; альбом — целиком в папку «Исполнитель - Альбом»',
    badge: '#137a96',
    site: /^https?:\/\/([\w-]+\.)?bandcamp\.com\//i,
  },
};

const DEFAULTS = {mode: 'video', dir: '~/Desktop'};

// Поля прогресса загрузки от помощника (с 1.4): pct; done/total — байты, estimate — total оценочный;
// eta — секунд до конца; item/items — трек альбома; stage — этап после скачивания. Старый помощник шлёт только pct.
const PROGRESS_FIELDS = ['pct', 'done', 'total', 'estimate', 'eta', 'item', 'items', 'stage'];

const STAGE_TEXT = {merge: 'Склейка дорожек…', audio: 'Конвертация в mp3…', tags: 'Обложка и теги…'};

// Размеры как в Finder (1000, не 1024); единица — по размеру целого: "288 из 465 МБ", "1,2 из 2,4 ГБ".
function sizeText(done, total, estimate) {
  const giga = total >= 1e9;
  const fmt = bytes => giga ? (bytes / 1e9).toFixed(1).replace('.', ',') : String(Math.round(bytes / 1e6));
  return `${fmt(done ?? 0)} из ${estimate ? '≈' : ''}${fmt(total)} ${giga ? 'ГБ' : 'МБ'}`;
}

// 41 → "0:41", 3725 → "1:02:05".
function durationText(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor(sec / 60) % 60;
  const s = String(sec % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

// Прогресс одной строкой: "62% · 288 из 465 МБ · ещё 0:41", "Трек 4 из 11 · 30%", "Склейка дорожек…".
// На паузе без ETA: докачка начнётся неизвестно когда.
function progressText({pct, done, total, estimate, eta, item, items, stage, paused}) {
  if (stage && !paused) return STAGE_TEXT[stage] ?? '…';
  const parts = [];
  if (items) parts.push(`Трек ${item} из ${items}`);
  parts.push(pct == null ? '…' : `${pct}%`);
  if (!items && total) parts.push(sizeText(done, total, estimate));
  if (!items && !paused && eta != null) parts.push(`ещё ${durationText(eta)}`);
  return parts.join(' · ');
}

const iconPath = mode => `icons/${mode}.svg`;

const isPage = (url = '') => /^https?:\/\//.test(url);

// Режим сайта страницы (Mixcloud, Bandcamp) или undefined.
const siteMode = (url = '') => Object.keys(MODES).find(key => MODES[key].site?.test(url));

// Режим для страницы: режим её сайта, иначе выбранный в настройках.
const modeFor = (url, chosen) => siteMode(url) || chosen;

const YOUTUBE_HOST = /^((www|m|music)\.)?youtube\.com$/;
// Разделы Mixcloud, а не профили; '' — главная.
const MIXCLOUD_SECTIONS = new Set(['', 'discover', 'search', 'dashboard', 'settings', 'upload']);

// Есть ли на странице что скачать: ролик, плейлист или канал YouTube, выпуск или профиль Mixcloud,
// страница артиста Bandcamp. Главная, поиск и ленты сайтов — нет. Другие сайты — тоже нет:
// там yt-dlp отвечал "Unsupported URL".
function canGrab(url = '') {
  if (!isPage(url)) return false;
  const {hostname, pathname, searchParams} = new URL(url);
  if (hostname === 'youtu.be') return pathname.length > 1;
  if (YOUTUBE_HOST.test(hostname)) {
    if (pathname === '/watch') return searchParams.has('v');
    if (pathname === '/playlist') return searchParams.has('list');
    return /^\/(@|(shorts|live|embed|channel|c|user|browse)\/.)/.test(pathname);
  }
  const site = siteMode(url);
  if (site === 'mixcloud') return !MIXCLOUD_SECTIONS.has(pathname.split('/')[1]);
  // bandcamp.com без поддомена артиста — витрина и страницы слушателей.
  if (site === 'bandcamp') return !/^((www|daily)\.)?bandcamp\.com$/.test(hostname);
  return false;
}

async function getSettings() {
  const stored = await browser.storage.local.get(Object.keys(DEFAULTS));
  const settings = {...DEFAULTS, ...stored};
  // Mixcloud до 1.0.2 выбирался вручную: такой сохранённый режим сбрасываем.
  if (!MODES[settings.mode] || MODES[settings.mode].site) settings.mode = DEFAULTS.mode;
  return settings;
}
