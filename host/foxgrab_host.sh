#!/bin/sh
# Запуск помощника FoxGrab: Firefox находит этот файл по foxgrab.json (его пишет install.sh).
# Интерпретатор ищется при каждом запуске: ссылку /opt/homebrew/bin/python3 brew держит только у Python
# по умолчанию — 10.10.2026 им стал 3.15, и у установленного 3.14 ссылка пропала, помощник перестал запускаться.
# Порядок: python3 из brew → самый новый python3.N из brew → системный /usr/bin/python3.
dir=$(cd "$(dirname "$0")" && pwd)
py=/opt/homebrew/bin/python3
if [ ! -x "$py" ]; then
  newest=$(/bin/ls /opt/homebrew/bin 2>/dev/null | /usr/bin/grep -E '^python3\.[0-9]+$' | /usr/bin/sort -t. -k2 -n | /usr/bin/tail -n 1)
  py=/opt/homebrew/bin/$newest
  [ -n "$newest" ] && [ -x "$py" ] || py=/usr/bin/python3
fi
exec "$py" "$dir/foxgrab_host.py" "$@"
