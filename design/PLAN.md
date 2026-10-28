# План реализации — веха «Редизайн 1.4 — вариант А»

Спецификация и макеты — [`README.md`](README.md). Задачи — [`issues/`](issues/), на GitHub их создаёт [`github-plan.sh`](github-plan.sh).

| # | Задача | Где | Зависит от | Оценка |
|---|---|---|---|---|
| 1 | [Токены и общие стили](issues/01-tokens.md) | `tokens.css`, `popup.css`, `options.css` | — | S |
| 2 | [Шапка панели: страница, «Скачать», сегменты](issues/02-panel-header.md) | `popup.*`, `panelState` | 1 | M |
| 3 | [Помощник: подробный прогресс](issues/03-host-progress.md) | `foxgrab_host.py`, `background.js` | — | M |
| 4 | [Строки загрузок](issues/04-job-rows.md) | `popup.*` | 1, 3 | M |
| 5 | [Ошибки в панели и бейдж «!»](issues/05-errors.md) | `background.js`, `popup.*`, помощник | 4 | M |
| 6 | [Список «Готово» и «Открыть панель»](issues/06-done-list.md) | `background.js`, `popup.*` | 4 | S |
| 7 | [Страница настроек](issues/07-options.md) | `options.*`, помощник (`ping`) | 1 | S |
| 8 | [Проверка и выпуск 1.4.0](issues/08-release.md) | README, `manifest.json` | все | S |

Порядок: 1 → (2, 3, 7 параллельно) → 4 → (5, 6) → 8. Задачи 3 и 5 меняют протокол с помощником — поля только добавляются, старое `pct` остаётся, так что старый xpi с новым помощником не ломается.

## Создать веху и задачи на GitHub

```sh
cd ~/Git/FoxGrab
design/github-plan.sh          # веха + 8 задач с меткой design
design/github-plan.sh <номер>  # то же + на доску проекта (нужен gh auth refresh -s project)
```
