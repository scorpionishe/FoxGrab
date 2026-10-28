#!/bin/bash
# Создаёт на GitHub веху «Редизайн 1.4 — вариант А» и задачи из design/issues/*.md
# (первая строка файла — заголовок, остальное — текст). Повторный запуск ничего не дублирует.
# Если задан номер доски проекта — добавляет задачи на неё:
#   design/github-plan.sh            # только веха и задачи
#   design/github-plan.sh 3          # + доска проекта №3 владельца scorpionishe
# Для доски нужен scope project: gh auth refresh -s project
set -euo pipefail
cd "$(dirname "$0")"

REPO=scorpionishe/FoxGrab
OWNER=scorpionishe
PROJECT=${1:-}
TITLE='Редизайн 1.4 — вариант А'
DESC='Редизайн панели, кнопки и настроек по варианту А «Один клик». Спецификация и макеты: design/README.md'

milestone=$(gh api "repos/$REPO/milestones?state=all&per_page=100" \
  --jq ".[] | select(.title == \"$TITLE\") | .number")
if [ -z "$milestone" ]; then
  milestone=$(gh api "repos/$REPO/milestones" -f title="$TITLE" -f description="$DESC" --jq .number)
  echo "Веха создана: #$milestone"
else
  echo "Веха уже есть: #$milestone"
fi

gh api "repos/$REPO/labels/design" >/dev/null 2>&1 \
  || gh api "repos/$REPO/labels" -f name=design -f color=6b4fbb -f description='Редизайн' >/dev/null

existing=$(gh api "repos/$REPO/issues?milestone=$milestone&state=all&per_page=100" --jq '.[].title')
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT

for file in issues/*.md; do
  title=$(head -n 1 "$file")
  if grep -qxF "$title" <<<"$existing"; then
    echo "Уже есть: $title"
    continue
  fi
  tail -n +3 "$file" > "$tmp"
  url=$(gh api "repos/$REPO/issues" -f title="$title" -F body=@"$tmp" \
    -F milestone="$milestone" -f 'labels[]=design' --jq .html_url)
  echo "Создана: $url"
  if [ -n "$PROJECT" ]; then
    gh project item-add "$PROJECT" --owner "$OWNER" --url "$url" >/dev/null && echo "  → на доске $PROJECT"
  fi
done
