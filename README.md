# FoxGrab

Расширение Firefox: кнопка в панели скачивает текущую вкладку через yt-dlp в заданную папку, без диалогов.

## Режимы

| Режим | Что сохраняется |
|---|---|
| Видео | mp4 до 1080p (куки Firefox) |
| MP3 | звук ролика в mp3 (куки Firefox) |
| Mixcloud | mp3 лучшего качества с обложкой и метаданными; выпуски HOTR называются `HOTR EP<номер>` |
| Обложка | превью ролика в jpg |

Режим и папка задаются в настройках расширения (about:addons → FoxGrab → Настройки). Режим также меняется правым кликом по кнопке; иконка кнопки показывает текущий режим.
На кнопке отображается прогресс (одна загрузка) или число загрузок; по окончании приходит уведомление, клик по нему показывает файл в Finder.

## Как устроено

Расширение само yt-dlp запустить не может, поэтому ему помогает `host/foxgrab_host.py` — помощник, которого Firefox запускает через native messaging.
Помощник получает режим, адрес и папку, запускает yt-dlp и возвращает прогресс и путь к файлу. При выходе из Firefox незавершённые загрузки останавливаются; yt-dlp докачает их при повторном клике.

## Установка на новом маке

1. `brew install python yt-dlp ffmpeg deno`
2. `gh repo clone scorpionishe/FoxGrab ~/Git/FoxGrab && ~/Git/FoxGrab/install.sh` — помощник регистрируется в `~/Library/Application Support/Mozilla/NativeMessagingHosts/foxgrab.json`.
3. `gh release download -R scorpionishe/FoxGrab -p '*.xpi' -D ~/Downloads` — подписанный xpi из последнего релиза (в git его нет, а одну версию AMO дважды не подписывает); открыть его в Firefox и подтвердить установку.

## Обновление

1. Поднять `version` в `extension/manifest.json` (addons.mozilla.org не подписывает одну версию дважды).
2. `./sign.sh` — lint и подпись в скрытом канале (unlisted); ключи AMO берутся из `WEB_EXT_API_KEY` / `WEB_EXT_API_SECRET` (`~/.zshrc.local`).
3. Закоммитить, `git push`, выложить релиз: `gh release create v<версия> web-ext-artifacts/foxgrab-<версия>.xpi --title "FoxGrab <версия>" --notes "..."`.
4. Установить новый `.xpi` поверх старого на каждом маке.

Правки помощника подхватываются сразу: Firefox запускает его заново на каждое подключение.
