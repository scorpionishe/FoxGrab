Помощник: подробный прогресс — размер, ETA, трек альбома, этап

Нужно для мета-строки загрузки: `62% · 288 из 465 МБ · ещё 0:41`, `Трек 4 из 11 · 30%`, `Склейка дорожек…`.

- [ ] yt-dlp с `--progress-template` (JSON в строке): `downloaded_bytes`, `total_bytes` / `total_bytes_estimate`, `eta`, `speed`, `info.playlist_index`, `info.n_entries`
- [ ] Этап после 100%: по строкам `[Merger]`, `[ExtractAudio]`, `[EmbedThumbnail]`, `[Metadata]` → `stage: 'merge' | 'audio' | 'tags'`
- [ ] Событие `progress` расширить полями `{pct, done, total, estimate, eta, item, items, stage}`; старое поле `pct` оставить
- [ ] Альбом Bandcamp: общий `pct` как сейчас + `item/items`
- [ ] Фон хранит новые поля в `jobs` и отдаёт в `panelState`; подсказка кнопки — тоже с ETA
- [ ] Неизвестный размер (HLS): «≈» при `estimate`, без него только проценты
