// Общее для фона и страницы настроек: режимы кнопки и настройки по умолчанию.

const HOST = 'foxgrab';

const MODES = {
  video: {title: 'Видео', hint: 'mp4 до 1080p', color: '#e5322d'},
  mp3: {title: 'MP3', hint: 'звук ролика в mp3', color: '#e88400'},
  mixcloud: {title: 'Mixcloud', hint: 'mp3 лучшего качества с обложкой, HOTR → "HOTR EP<номер>"', color: '#6363ff'},
  thumb: {title: 'Обложка', hint: 'превью ролика в jpg', color: '#13a07e'},
};

const DEFAULTS = {mode: 'video', dir: '~/Desktop'};

const iconPath = mode => `icons/${mode}.svg`;

async function getSettings() {
  const stored = await browser.storage.local.get(Object.keys(DEFAULTS));
  const settings = {...DEFAULTS, ...stored};
  if (!MODES[settings.mode]) settings.mode = DEFAULTS.mode;
  return settings;
}
