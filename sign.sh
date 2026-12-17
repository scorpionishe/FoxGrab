#!/bin/bash
# Подписывает расширение на addons.mozilla.org в скрытом канале (unlisted) → web-ext-artifacts/foxgrab-<версия>.xpi.
# Ключи AMO — WEB_EXT_API_KEY / WEB_EXT_API_SECRET (лежат в ~/.zshrc.local).
# Каждая подпись требует новую версию в extension/manifest.json.
set -euo pipefail
cd "$(dirname "$0")"

# Версия web-ext закреплена: пакет из npm запускается с ключами AMO, обновлять — осознанно.
WEB_EXT=web-ext@10.7.0

# Из ~/.zshrc.local берём только два ключа: файл пишется для zsh, и bash мог бы споткнуться
# на остальных строках.
if [ -z "${WEB_EXT_API_KEY:-}" ] && [ -f ~/.zshrc.local ]; then
  eval "$(grep -E '^export WEB_EXT_API_(KEY|SECRET)=' ~/.zshrc.local)"
fi
: "${WEB_EXT_API_KEY:?нет WEB_EXT_API_KEY}" "${WEB_EXT_API_SECRET:?нет WEB_EXT_API_SECRET}"

# web-ext получает чистое окружение: остальные секреты интерактивного шелла ему ни к чему.
web_ext() {
  /usr/bin/env -i HOME="$HOME" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" LANG="${LANG:-en_US.UTF-8}" \
    WEB_EXT_API_KEY="$WEB_EXT_API_KEY" WEB_EXT_API_SECRET="$WEB_EXT_API_SECRET" \
    npx --yes "$WEB_EXT" "$@"
}

web_ext lint --self-hosted --source-dir extension
web_ext sign --source-dir extension --artifacts-dir web-ext-artifacts --channel unlisted

# web-ext называет файл хешем; переименовываем в foxgrab-<версия>.xpi. Без nullglob несовпавший
# шаблон остался бы строкой и mv упал бы уже после подписи — проверяем результат явно.
version=$(jq -r .version extension/manifest.json)
shopt -s nullglob
for xpi in web-ext-artifacts/*-"$version".xpi; do
  [ "$xpi" = "web-ext-artifacts/foxgrab-$version.xpi" ] || mv "$xpi" "web-ext-artifacts/foxgrab-$version.xpi"
done
if [ ! -f "web-ext-artifacts/foxgrab-$version.xpi" ]; then
  echo "Подписано, но файл *-$version.xpi в web-ext-artifacts не найден — переименуй вручную" >&2
  exit 1
fi
echo "Готово: web-ext-artifacts/foxgrab-$version.xpi"
