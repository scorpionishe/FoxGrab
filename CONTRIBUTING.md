# Как помочь проекту FoxGrab

Спасибо за интерес к FoxGrab! Перед началом работы ознакомься с [Кодексом поведения](CODE_OF_CONDUCT.md) и устройством проекта в [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Сообщить об ошибке

Открой задачу через [шаблон отчёта об ошибке](https://github.com/scorpionishe/FoxGrab/issues/new?template=bug_report.yml). Чтобы ошибку можно было быстро воспроизвести, укажи:

- версии FoxGrab, Firefox, macOS и `yt-dlp`;
- режим скачивания и шаги воспроизведения;
- фрагмент журнала помощника из `~/Library/Logs/FoxGrab/host.log` (предварительно удалив из него чувствительные данные, если они там есть).

Если проблема касается безопасности — не открывай публичную задачу, посмотри [SECURITY.md](SECURITY.md).

## Предложить идею или новый сайт

Открой задачу через [шаблон предложения](https://github.com/scorpionishe/FoxGrab/issues/new?template=feature_request.yml).

Кнопка FoxGrab активна только на поддерживаемых страницах (логика в функции `canGrab` в `extension/common.js`). Если нужен новый сайт, приложи пример публичной ссылки, которую `yt-dlp` умеет скачивать.

## Pull Request

1. Сделай форк репозитория и создай ветку от `master`.
2. Внеси изменения:
   - в JavaScript используй одинарные кавычки и стиль существующего кода;
   - держи изменения сфокусированными на одной логической задаче.
3. Проверь изменения локально:
   - **Расширение (`extension/`):** открой `about:debugging#/runtime/this-firefox` → **Загрузить временное дополнение** → `extension/manifest.json`. Если установлен `web-ext`, дополнительно прогони `web-ext lint --source-dir extension --self-hosted`.
   - **Помощник (`host/`):** после правок запусти `./install.sh`, чтобы обновить установленную копию в `~/Library/Application Support/FoxGrab/`.
4. Обнови `README.md` или `docs/DEVELOPMENT.md`, если изменилось поведение или протокол.
5. Не меняй `version` в `extension/manifest.json`, `updates.json` и не добавляй подписанные `.xpi`: релизы и подпись на AMO оформляет мейнтейнер.
6. Открой Pull Request в `master` и заполни шаблон описания.

## Лицензия

Отправляя Pull Request, ты соглашаешься, что твои изменения будут распространяться под лицензией [MIT](LICENSE).
