#!/bin/bash
# Регистрирует помощника FoxGrab в Firefox (native messaging) для текущего пользователя.
# Firefox находит помощника по этому файлу; путь абсолютный, поэтому после переноса репозитория — запустить снова.
set -euo pipefail
cd "$(dirname "$0")"

HOST="$PWD/host/foxgrab_host.py"
DIR="$HOME/Library/Application Support/Mozilla/NativeMessagingHosts"

chmod +x "$HOST"
mkdir -p "$DIR"
cat > "$DIR/foxgrab.json" <<JSON
{
  "name": "foxgrab",
  "description": "FoxGrab: yt-dlp для расширения Firefox",
  "path": "$HOST",
  "type": "stdio",
  "allowed_extensions": ["foxgrab@scorpionishe.ru"]
}
JSON
echo "Помощник зарегистрирован: $DIR/foxgrab.json"

for tool in python3 yt-dlp ffmpeg deno; do
  [ -x "/opt/homebrew/bin/$tool" ] || echo "Нет /opt/homebrew/bin/$tool: brew install ${tool/python3/python}"
done
