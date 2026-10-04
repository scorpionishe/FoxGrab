#!/bin/bash
# Подписывает расширение на addons.mozilla.org в скрытом канале (unlisted) → web-ext-artifacts/*.xpi.
# Ключи AMO — WEB_EXT_API_KEY / WEB_EXT_API_SECRET (лежат в ~/.zshrc.local).
# Каждая подпись требует новую версию в extension/manifest.json.
set -euo pipefail
cd "$(dirname "$0")"

if [ -z "${WEB_EXT_API_KEY:-}" ] && [ -f ~/.zshrc.local ]; then
  source ~/.zshrc.local
fi
: "${WEB_EXT_API_KEY:?нет WEB_EXT_API_KEY}" "${WEB_EXT_API_SECRET:?нет WEB_EXT_API_SECRET}"

npx --yes web-ext@latest lint --source-dir extension
npx --yes web-ext@latest sign --source-dir extension --artifacts-dir web-ext-artifacts --channel unlisted
