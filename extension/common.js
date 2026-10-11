// Общее для фона и страницы настроек: режимы кнопки и настройки по умолчанию.

const HOST = 'foxgrab';

// site — режим своего сайта: включается сам на его страницах и вручную не выбирается.
const MODES = {
  video: {title: 'Видео', hint: 'mp4 до 1080p', color: '#e5322d'},
  mp3: {title: 'MP3', hint: 'звук ролика в mp3', color: '#e88400'},
  thumb: {title: 'Обложка', hint: 'превью ролика в jpg', color: '#13a07e'},
  mixcloud: {
    title: 'Mixcloud',
    hint: 'включается сам на mixcloud.com: mp3 лучшего качества с обложкой, HOTR → "HOTR EP<номер>"',
    color: '#6363ff',
    site: /^https?:\/\/([\w-]+\.)?mixcloud\.com\//i,
  },
  // Свои домены артистов Bandcamp с мая 2026 не поддерживает и перенаправляет на *.bandcamp.com.
  bandcamp: {
    title: 'Bandcamp',
    hint: 'включается сам на bandcamp.com: mp3 с обложкой и метаданными; альбом — целиком, в папку "Исполнитель - Альбом"',
    color: '#1da0c3',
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
