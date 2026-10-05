#!/opt/homebrew/bin/python3
"""FoxGrab: помощник расширения Firefox (native messaging).

Firefox общается с ним через stdin/stdout: 4 байта длины + JSON. Помощник
запускает yt-dlp и шлёт обратно прогресс и путь к готовому файлу.
"""
import json
import logging
import os
import re
import signal
import struct
import subprocess
import sys
import threading
import time
from logging.handlers import RotatingFileHandler

# Firefox запускает помощника с голым PATH: без brew yt-dlp не найдёт ffmpeg и deno.
ENV = dict(os.environ, PATH='/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin')

# Журнал для разбора сбоев: команды, запуски и завершения yt-dlp, строки диагностики расширения.
LOG_DIR = os.path.expanduser('~/Library/Logs/FoxGrab')
os.makedirs(LOG_DIR, exist_ok=True)
log = logging.getLogger('foxgrab')
_handler = RotatingFileHandler(os.path.join(LOG_DIR, 'host.log'), maxBytes=1_000_000, backupCount=1, encoding='utf-8')
_handler.setFormatter(logging.Formatter('%(asctime)s [%(process)d] %(message)s'))
log.addHandler(_handler)
log.setLevel(logging.INFO)
threading.excepthook = lambda a: log.error('поток упал', exc_info=(a.exc_type, a.exc_value, a.exc_traceback))

NAME = '%(title).200B.%(ext)s'  # обрезка по байтам: кириллица вдвое длиннее латиницы
# Сначала H.264 (avc1) до 1080p: AV1, который YouTube отдаёт в mp4 всё чаще, QuickTime на маках до M3 не играет.
# Порядок: раздельные дорожки по https (H.264, затем любой mp4), потом готовый H.264 одним файлом
# (HLS от web_safari, если раздельных нет), в конце любой mp4.
VIDEO_FORMAT = ('bv[height<=1080][vcodec^=avc1][protocol=https]+ba[ext=m4a]'
                '/bv[height<=1080][ext=mp4][protocol=https]+ba[ext=m4a]'
                '/b[height<=1080][vcodec^=avc1]/b[ext=mp4]')
HOTR = re.compile(r'mixcloud\.com/HOTR/hour-of-the-riff-episode-(\d+)', re.I)
# YouTube: куки Firefox, как в букмарклетах. Клиент web_safari в дополнение к стандартным: части роликов
# YouTube отдаёт стандартным клиентам только 360p (остальное — потоком SABR, который yt-dlp не качает),
# а web_safari — HLS до 1080p. HLS качается фрагментами, -N 8 — по 8 параллельно.
YOUTUBE = ['--cookies-from-browser', 'firefox', '--extractor-args', 'youtube:player_client=default,web_safari', '-N', '8']
FILE_AFTER_MOVE = ['--print', 'after_move:FGFILE %(filepath)s']

lock = threading.Lock()
procs = set()


def send(msg):
    data = json.dumps(msg, ensure_ascii=False).encode()
    with lock:
        sys.stdout.buffer.write(struct.pack('=I', len(data)) + data)
        sys.stdout.buffer.flush()


def receive():
    head = sys.stdin.buffer.read(4)
    if len(head) < 4:
        return None
    return json.loads(sys.stdin.buffer.read(struct.unpack('=I', head)[0]))


def resolve_dir(path):
    path = os.path.abspath(os.path.expanduser(path or ''))
    if not os.path.isdir(path):
        raise ValueError(f'нет такой папки: {path}')
    if not os.access(path, os.W_OK):
        raise ValueError(f'нет прав на запись: {path}')
    return path


def mode_args(mode, url):
    if mode == 'video':
        return YOUTUBE + ['-f', VIDEO_FORMAT, '--merge-output-format', 'mp4', '-o', NAME] + FILE_AFTER_MOVE
    if mode == 'mp3':
        return YOUTUBE + ['-x', '--audio-format', 'mp3', '-o', NAME] + FILE_AFTER_MOVE
    if mode == 'mixcloud':
        episode = HOTR.search(url)
        name = f'HOTR EP{episode[1]}.%(ext)s' if episode else NAME
        return ['-x', '--audio-format', 'mp3', '--audio-quality', '0', '--embed-thumbnail',
                '--embed-metadata', '-N', '8', '-o', name] + FILE_AFTER_MOVE
    if mode == 'thumb':
        # При --skip-download стадия after_move не наступает, путь обложки печатаем после ролика.
        return YOUTUBE + ['--skip-download', '--write-thumbnail', '--convert-thumbnails', 'jpg', '-o', NAME,
                          '--print', 'after_video:FGFILE %(thumbnails.-1.filepath)s']
    raise ValueError(f'неизвестный режим: {mode}')


def explain(lines, code):
    errors = [l for l in lines if l.startswith('ERROR:')]
    text = (errors or [l for l in lines if l.strip()] or [f'yt-dlp завершился с кодом {code}'])[-1]
    text = re.sub(r'^ERROR:\s*(\[[^\]]+\]\s*[\w-]+:\s*)?', '', text.strip())
    return text[:300]


def watch(job, proc):
    started = time.monotonic()
    errors = []
    reader = threading.Thread(target=lambda: errors.extend(proc.stderr), daemon=True)
    reader.start()
    file, last = None, -1
    for line in proc.stdout:
        if line.startswith('FGPCT'):
            try:
                pct = int(float(line.split()[1].rstrip('%')))
            except (IndexError, ValueError):
                continue
            if pct != last:
                last = pct
                send({'event': 'progress', 'job': job, 'pct': pct})
        elif line.startswith('FGFILE '):
            file = line[7:].rstrip('\n')
    proc.wait()
    reader.join()
    procs.discard(proc)
    took = time.monotonic() - started
    if proc.returncode == 0 and file and os.path.exists(file):
        log.info('%s: готово за %.0f с: %s', job, took, file)
        send({'event': 'done', 'job': job, 'file': file})
    elif proc.returncode == 0:
        log.info('%s: yt-dlp ничего не сохранил (%.0f с)', job, took)
        send({'event': 'error', 'job': job, 'error': 'yt-dlp ничего не сохранил'})
    else:
        log.info('%s: yt-dlp завершился с кодом %s за %.0f с: %s', job, proc.returncode, took, explain(errors, proc.returncode))
        send({'event': 'error', 'job': job, 'error': explain(errors, proc.returncode)})


def download(msg):
    outdir = resolve_dir(msg.get('dir'))
    url = msg['url']
    args = ['yt-dlp', '--no-playlist', '--newline', '--progress',
            '--progress-template', 'download:FGPCT %(progress._percent_str)s',
            '-P', outdir, *mode_args(msg.get('mode'), url), '--', url]
    try:
        proc = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                env=ENV, text=True, start_new_session=True)
    except FileNotFoundError:
        raise ValueError('не найден yt-dlp: brew install yt-dlp')
    procs.add(proc)
    log.info('%s: %s %s → yt-dlp %d', msg['job'], msg.get('mode'), url, proc.pid)
    threading.Thread(target=watch, args=(msg['job'], proc), daemon=True).start()
    return {}


def handle(msg):
    cmd = msg.get('cmd')
    for line in msg.get('trace') or []:
        log.info('расширение: %s', line)
    if cmd != 'download':
        log.info('команда %s', cmd)
    try:
        if cmd == 'ping':
            out = subprocess.run(['yt-dlp', '--version'], capture_output=True, text=True, env=ENV)
            result = {'ytdlp': out.stdout.strip() or 'не найден'}
        elif cmd == 'check_dir':
            result = {'path': resolve_dir(msg.get('dir'))}
        elif cmd == 'download':
            result = download(msg)
        elif cmd == 'open':
            subprocess.run(['open', resolve_dir(msg.get('dir'))], check=True)
            result = {}
        elif cmd == 'reveal':
            subprocess.run(['open', '-R', msg['path']], check=True)
            result = {}
        else:
            raise ValueError(f'неизвестная команда: {cmd}')
        send({'reply': msg.get('reqId'), 'ok': True, **result})
    except Exception as e:
        log.info('команда %s: ошибка: %s', cmd, e)
        send({'reply': msg.get('reqId'), 'ok': False, 'error': str(e)})


def main():
    log.info('старт')
    try:
        while (msg := receive()) is not None:
            handle(msg)
        log.info('Firefox закрыл порт, идущих загрузок: %d', len(procs))
    except BaseException:
        log.exception('помощник упал, идущих загрузок: %d', len(procs))
        raise
    finally:
        # Порт закрыт (выход из браузера, перезагрузка расширения) или помощник упал: останавливаем
        # загрузки вместе с ffmpeg. Недокачанное остаётся в .part, yt-dlp докачает при повторе.
        for proc in list(procs):
            try:
                os.killpg(proc.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass


if __name__ == '__main__':
    main()
