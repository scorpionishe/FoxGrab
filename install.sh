#!/bin/bash
# Устанавливает помощника FoxGrab в ~/Library/Application Support/FoxGrab
# и регистрирует его в Firefox (native messaging) для текущего пользователя.
# Работает как из локального репозитория (./install.sh), так и без клонирования:
#   curl -fsSL https://raw.githubusercontent.com/scorpionishe/FoxGrab/master/install.sh | bash
set -euo pipefail

APP_DIR="$HOME/Library/Application Support/FoxGrab"
MANIFEST_DIR="$HOME/Library/Application Support/Mozilla/NativeMessagingHosts"
HOST="$APP_DIR/foxgrab_host.sh"
RAW_BASE="https://raw.githubusercontent.com/scorpionishe/FoxGrab/master/host"
FILES=(foxgrab_host.sh foxgrab_host.py)

TMP_DIR=""
cleanup() {
  if [ -n "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT

SCRIPT_PATH="${BASH_SOURCE[0]:-}"
SRC_DIR=""
if [ -n "$SCRIPT_PATH" ] && [ -f "$SCRIPT_PATH" ]; then
  candidate="$(cd "$(dirname "$SCRIPT_PATH")" && pwd)/host"
  if [ -f "$candidate/foxgrab_host.sh" ] && [ -f "$candidate/foxgrab_host.py" ]; then
    SRC_DIR="$candidate"
  fi
fi

if [ -z "$SRC_DIR" ]; then
  TMP_DIR="$(mktemp -d)"
  for file in "${FILES[@]}"; do
    curl -fsSL "$RAW_BASE/$file" -o "$TMP_DIR/$file"
  done
  SRC_DIR="$TMP_DIR"
fi

mkdir -p "$APP_DIR" "$MANIFEST_DIR"
for file in "${FILES[@]}"; do
  tmp="$APP_DIR/.$file.tmp.$$"
  cp "$SRC_DIR/$file" "$tmp"
  chmod 755 "$tmp"
  mv -f "$tmp" "$APP_DIR/$file"
done

tmp_manifest="$MANIFEST_DIR/.foxgrab.json.tmp.$$"
cat > "$tmp_manifest" <<JSON
{
  "name": "foxgrab",
  "description": "FoxGrab: yt-dlp для расширения Firefox",
  "path": "$HOST",
  "type": "stdio",
  "allowed_extensions": ["foxgrab@scorpionishe.ru"]
}
JSON
mv -f "$tmp_manifest" "$MANIFEST_DIR/foxgrab.json"

echo "Помощник установлен: $APP_DIR"
echo "Регистрация в Firefox: $MANIFEST_DIR/foxgrab.json"

for tool in yt-dlp ffmpeg deno; do
  [ -x "/opt/homebrew/bin/$tool" ] || echo "Нет /opt/homebrew/bin/$tool: brew install $tool"
done
