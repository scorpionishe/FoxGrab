// Общее для фона и страницы настроек: режимы кнопки и настройки по умолчанию.

const HOST = 'foxgrab';

// site — режим своего сайта: включается сам на его страницах и вручную не выбирается.
// badge — фон бейджа кнопки, совпадает с --<режим>-bg в tokens.css: белый текст на нём читается (≥ 4.5).
// Остальные цвета режимов — переменные --<режим>-fg / --<режим>-bg в tokens.css.
const MODES = {
  video: {title: 'Видео', hint: 'mp4 до 1080p', badge: '#b3261e'},
  mp3: {title: 'MP3', hint: 'звук ролика в mp3', badge: '#a85f00'},
  thumb: {title: 'Обложка', hint: 'превью ролика в jpg', badge: '#0b7a5f'},
  mixcloud: {
    title: 'Mixcloud',
    hint: 'включается сам на mixcloud.com: mp3 лучшего качества с обложкой, HOTR → "HOTR EP<номер>"',
    badge: '#4646c8',
    site: /^https?:\/\/([\w-]+\.)?mixcloud\.com\//i,
  },
  // Свои домены артистов Bandcamp с мая 2026 не поддерживает и перенаправляет на *.bandcamp.com.
  bandcamp: {
    title: 'Bandcamp',
    hint: 'включается сам на bandcamp.com: mp3 с обложкой и метаданными; альбом — целиком, в папку "Исполнитель - Альбом"',
    badge: '#137a96',
    site: /^https?:\/\/([\w-]+\.)?bandcamp\.com\//i,
  },
};

const DEFAULTS = {mode: 'video', dir: '~/Desktop'};

const iconPath = mode => `icons/${mode}.svg`;

const isPage = (url = '') => /^https?:\/\//.test(url);

// Режим сайта страницы (Mixcloud, Bandcamp) или undefined.
const siteMode = (url = '') => Object.keys(MODES).find(key => MODES[key].site?.test(url));

// Режим для страницы: режим её сайта, иначе выбранный в настройках.
const modeFor = (url, chosen) => siteMode(url) || chosen;

async function getSettings() {
  const stored = await browser.storage.local.get(Object.keys(DEFAULTS));
  const settings = {...DEFAULTS, ...stored};
  // Mixcloud до 1.0.2 выбирался вручную: такой сохранённый режим сбрасываем.
  if (!MODES[settings.mode] || MODES[settings.mode].site) settings.mode = DEFAULTS.mode;
  return settings;
}
