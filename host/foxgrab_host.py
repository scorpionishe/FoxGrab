#!/usr/bin/env python3
"""FoxGrab: помощник расширения Firefox (native messaging).

Firefox общается с ним через stdin/stdout: 4 байта длины + JSON. Помощник
запускает yt-dlp и шлёт обратно прогресс и путь к готовому файлу.
"""
import fcntl
import hashlib
import json
import logging
import os
import platform
import re
import secrets
import shutil
import signal
import struct
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# Firefox запускает помощника с голым PATH: без brew yt-dlp не найдёт ffmpeg и deno.
ENV = dict(os.environ, PATH='/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin')

# Журнал для разбора сбоев: команды, запуски и завершения yt-dlp, строки диагностики расширения.
LOG_DIR = os.path.expanduser('~/Library/Logs/FoxGrab')
LOG_FILE = os.path.join(LOG_DIR, 'host.log')
LOG_MAX = 1_000_000


def open_log():
    """Журнал больше LOG_MAX уходит в host.log.1 — один раз, при старте, дальше только дозапись.
    Помощников бывает два сразу (перезапуск Firefox при идущих загрузках), и ротация по ходу записи
    в каждом из них переименовывала бы файл из-под другого. Блокировка — на папке журнала."""
    os.makedirs(LOG_DIR, exist_ok=True)
    fd = os.open(LOG_DIR, os.O_RDONLY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        if os.path.exists(LOG_FILE) and os.path.getsize(LOG_FILE) > LOG_MAX:
            os.replace(LOG_FILE, LOG_FILE + '.1')
    finally:
        os.close(fd)
    return logging.FileHandler(LOG_FILE, encoding='utf-8')


log = logging.getLogger('foxgrab')
_handler = open_log()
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
# Bandcamp без покупки отдаёт mp3 128 kbps, и -x сохраняет его как есть, без перекодирования. У треков
# с бесплатной загрузкой есть ещё mp3-320 и mp3-v0 — берём их: сам yt-dlp выбрал бы ALAC и пережал его в mp3.
BANDCAMP_FORMAT = 'mp3-320/mp3-v0/ba'
# Альбом — целиком, в папку "Исполнитель - Альбом", треки с номерами.
BANDCAMP_ALBUM = ('%(album_artist,artist,uploader).100B - %(album,playlist_title).100B/'
                  '%(track_number,playlist_autonumber)02d %(track,title).150B.%(ext)s')
# Главная артиста (или /music) — дискография; с неё качается последний релиз.
BANDCAMP_ARTIST = re.compile(r'^https?://(?!www\.)[\w-]+\.bandcamp\.com(/music)?/?([?#]|$)', re.I)
# YouTube: куки Firefox, как в букмарклетах. Клиент web_safari в дополнение к стандартным: части роликов
# YouTube отдаёт стандартным клиентам только 360p (остальное — потоком SABR, который yt-dlp не качает),
# а web_safari — HLS до 1080p. HLS качается фрагментами, -N 8 — по 8 параллельно.
YOUTUBE = ['--cookies-from-browser', 'firefox', '--extractor-args', 'youtube:player_client=default,web_safari', '-N', '8']
FILE_AFTER_MOVE = ['--print', 'after_move:FGFILE %(filepath)s']
# Недокачанное (.part, фрагменты HLS, .ytdl) yt-dlp держит здесь, в папку загрузок попадает только готовый файл.
# Папка задачи зависит от режима и адреса, поэтому "Продолжить" и повторный клик докачивают с того же места.
CACHE = os.path.expanduser('~/Library/Caches/FoxGrab')
STALE = 7 * 86400  # недокачанное, которое не трогали неделю, удаляется при старте помощника

NO_YTDLP = 'не найден yt-dlp: brew install yt-dlp'

# Частые причины ошибок yt-dlp — человеческими словами для панели и уведомления; полный текст остаётся в журнале.
# Порядок важен: "Sign in to confirm your age" и "Private video. Sign in…" — раньше общего "войди".
REASONS = [
    (r'confirm your age|age-restricted|inappropriate for some users',
     'YouTube просит подтвердить возраст: войди в аккаунт YouTube в Firefox'),
    (r'not a bot', 'YouTube принял за бота: войди в аккаунт YouTube в Firefox'),
    (r'members-only|members on level|join this channel', 'видео только для спонсоров канала'),
    (r'private video', 'видео закрыто автором'),
    (r'sign in|log ?in|cookies for the authentication', 'сайт просит войти: войди в аккаунт в Firefox'),
    (r'ffmpeg (is )?not (installed|found)', 'не найден ffmpeg: brew install ffmpeg'),
    (r'unsupported url', 'сайт не поддерживается yt-dlp'),
    (r'geo restriction|not available (in|from) your (country|location)|available in your country',
     'видео недоступно из этой страны'),
    (r"content isn't available, try again later|rate-limited", 'YouTube временно ограничил загрузки: повтори через час'),
    (r'video unavailable|has been removed|no longer available', 'видео удалено или недоступно'),
    (r'http error 403', 'сайт отказал в доступе (HTTP 403): повтори или обнови yt-dlp'),
    (r'no space left|disk quota exceeded', 'не хватило места на диске'),
    (r'nodename nor servname|name resolution|timed out|connection (refused|reset)|network is unreachable',
     'нет связи с сайтом'),
]

# Строка прогресса: процент, номер ролика в списке и их число, скачано байт, размер, оценка размера, осталось секунд.
# Неизвестное поле yt-dlp печатает как NA.
PROGRESS = ('download:FGPCT %(progress._percent_str)s %(info.playlist_autonumber)s %(info.n_entries)s '
            '%(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s %(progress.eta)s')
# Этапы после скачивания — по строкам постобработчиков yt-dlp; расширение показывает их вместо процента.
STAGES = {'[Merger]': 'merge', '[FixupM3u8]': 'merge', '[ExtractAudio]': 'audio',
          '[EmbedThumbnail]': 'tags', '[Metadata]': 'tags'}

lock = threading.Lock()
running = {}  # job → yt-dlp
hold_lock = threading.Lock()
hold_stop = threading.Event()
hold_url = None


def ensure_hold_server():
    """Поднимает локальный HTTP-сервер, удерживающий фиктивную загрузку в Firefox.
    Пока она активна, Firefox при закрытии показывает предупреждение об активных загрузках."""
    global hold_url
    with hold_lock:
        if hold_url:
            return hold_url
        token = secrets.token_urlsafe(16)
        path = f'/hold/{token}'

        class HoldHandler(BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path != path:
                    self.send_error(404)
                    return
                self.send_response(200)
                self.send_header('Content-Type', 'application/octet-stream')
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                try:
                    while not hold_stop.is_set():
                        self.wfile.write(b'\0')
                        self.wfile.flush()
                        hold_stop.wait(15)
                except OSError:
                    pass

            def log_message(self, format, *args):
                pass

        server = ThreadingHTTPServer(('127.0.0.1', 0), HoldHandler)
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, daemon=True).start()
        hold_url = f'http://127.0.0.1:{server.server_address[1]}{path}'
        log.info('hold-сервер: %s', hold_url)
        return hold_url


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


def temp_dir(mode, url):
    return os.path.join(CACHE, hashlib.sha1(f'{mode} {url}'.encode()).hexdigest()[:16])


def sweep():
    """Удаляет брошенное недокачанное: папки задач, в которых ничего не менялось дольше STALE."""
    os.makedirs(CACHE, exist_ok=True)
    now = time.time()
    for entry in os.scandir(CACHE):
        try:
            newest = max([entry.stat().st_mtime] + [f.stat().st_mtime for f in os.scandir(entry.path)])
        except OSError:
            continue
        if now - newest > STALE:
            shutil.rmtree(entry.path, ignore_errors=True)
            log.info('удалено брошенное недокачанное: %s', entry.name)


def is_album(mode, url):
    return mode == 'bandcamp' and '/album/' in url


def latest_release(url):
    """Главная артиста Bandcamp → адрес последнего релиза. Одним вызовом yt-dlp "первый релиз, но целиком"
    не выразить: --playlist-items действует и на дискографию, и на альбом внутри неё.
    Идёт прямо в цикле команд и держит его секунду-две — только на клике по главной артиста."""
    try:
        out = subprocess.run(['yt-dlp', '--flat-playlist', '--playlist-items', '1', '--print', 'url', '--', url],
                             capture_output=True, text=True, env=ENV, timeout=60)
    except FileNotFoundError:
        raise ValueError(NO_YTDLP)
    except subprocess.TimeoutExpired:
        raise ValueError('страница артиста не ответила за минуту')
    release = out.stdout.strip().splitlines()[-1:]
    if out.returncode or not release:
        error = explain(out.stderr.splitlines(), out.returncode)
        log.info('страница артиста %s: %s', url, error)
        raise ValueError(f'на странице артиста не нашлось релизов: {human(error)}')
    return release[0]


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
    if mode == 'bandcamp':
        # --no-continue: трек после паузы качается заново. Иначе пауза в момент, когда трек уже скачан, но ещё
        # не переименован, ломает альбом насовсем: Bandcamp на докачку с конца файла отвечает 416, а повторный
        # запрос yt-dlp (2026.08.19) шлёт с тем же Range. Треки — единицы мегабайт, докачка им не нужна.
        return ['-f', BANDCAMP_FORMAT, '-x', '--audio-format', 'mp3', '--audio-quality', '0', '--no-continue',
                '--embed-thumbnail', '--embed-metadata',
                '-o', BANDCAMP_ALBUM if is_album(mode, url) else NAME] + FILE_AFTER_MOVE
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


def human(text):
    """Причина ошибки для расширения: частая — человеческими словами (REASONS), остальное — как есть."""
    return next((reason for pattern, reason in REASONS if re.search(pattern, text, re.I)), text)


def watch(job, proc, tmp):
    """Следит за yt-dlp до конца. Любой сбой наблюдения (кривой вывод, обрыв связи) задачу закрывает:
    иначе расширение ждало бы её конца вечно, а повтор упирался бы в "уже скачивается"."""
    try:
        follow(job, proc, tmp)
    except Exception as e:
        log.exception('%s: сбой наблюдения за yt-dlp', job)
        stopped = proc.stopped
        halt(proc, stopped or 'сбой')
        proc.wait()
        if running.get(job) is proc:
            del running[job]
        if not stopped:
            try:
                send({'event': 'error', 'job': job, 'error': f'сбой помощника: {e}'})
            except OSError:
                pass  # Firefox уже закрыл порт


def number(text):
    """Целое из поля строки прогресса; NA и прочее нечисловое — None."""
    try:
        return int(float(text))
    except ValueError:
        return None


def progress(fields):
    """Строка FGPCT (без метки) → поля события progress. В альбоме процент — по всему альбому:
    "45.3% 03 13" → (2 + 0.453) / 13, а item/items — номер трека и их число; байты и ETA — текущего трека.
    total — размер, а если yt-dlp его не знает (HLS) — оценка, тогда estimate."""
    pct = float(fields[0].rstrip('%'))
    item, items, done, total, guess, eta = (number(f) for f in (fields[1:7] + ['NA'] * 6)[:6])
    if item and items and items > 1:
        pct = ((item - 1) * 100 + pct) / items
    else:
        item = items = None
    return {'pct': int(pct), 'done': done, 'total': total or guess, 'estimate': not total and bool(guess),
            'eta': eta, 'item': item, 'items': items}


def follow(job, proc, tmp):
    started = time.monotonic()
    errors = []
    reader = threading.Thread(target=lambda: errors.extend(proc.stderr), daemon=True)
    reader.start()
    files, sent, sent_at, stage = [], None, 0, None
    for line in proc.stdout:
        if line.startswith('FGPCT'):
            try:
                state = progress(line.split()[1:])
            except (IndexError, ValueError):
                continue
            stage = None  # следующий трек альбома после конвертации предыдущего
            now = time.monotonic()
            # Событие — при смене процента или трека, а без них раз в секунду: размер и ETA меняются всё время.
            if sent is None or (state['pct'], state['item']) != (sent['pct'], sent['item']) or now - sent_at >= 1:
                sent, sent_at = state, now
                send({'event': 'progress', 'job': job, **state})
        elif line.startswith('FGFILE '):
            files.append(line[7:].rstrip('\n'))
        elif STAGES.get(line.split(' ', 1)[0], stage) != stage:
            stage = STAGES[line.split(' ', 1)[0]]
            send({'event': 'progress', 'job': job, **(sent or {'pct': None}), 'stage': stage})
    # Альбом — несколько файлов: в уведомлении и в Finder их папка.
    file = (files[0] if len(files) == 1 else os.path.commonpath(files)) if files else None
    proc.wait()
    reader.join()
    if running.get(job) is proc:  # после паузы под тем же job уже может идти новый yt-dlp
        del running[job]
    took = time.monotonic() - started
    if proc.stopped:
        # Пауза или отмена: расширение уже знает, ошибкой это не считается.
        log.info('%s: %s через %.0f с', job, proc.stopped, took)
    elif proc.returncode == 0 and file and os.path.exists(file):
        log.info('%s: готово за %.0f с: %s', job, took, file)
        if tmp:
            shutil.rmtree(tmp, ignore_errors=True)
        send({'event': 'done', 'job': job, 'file': file})
    elif proc.returncode == 0:
        log.info('%s: yt-dlp ничего не сохранил (%.0f с)', job, took)
        send({'event': 'error', 'job': job, 'error': 'yt-dlp ничего не сохранил'})
    else:
        error = explain(errors, proc.returncode)
        log.info('%s: yt-dlp завершился с кодом %s за %.0f с: %s', job, proc.returncode, took, error)
        send({'event': 'error', 'job': job, 'error': human(error)})


def download(msg):
    outdir = resolve_dir(msg.get('dir'))
    job, mode, url = msg['job'], msg.get('mode'), msg['url']
    if job in running:
        raise ValueError('уже скачивается')
    target = latest_release(url) if mode == 'bandcamp' and BANDCAMP_ARTIST.match(url) else url
    paths = ['-P', outdir]
    # Обложке временная папка не нужна: докачивать нечего, а с --skip-download yt-dlp
    # переносит jpg из временной папки, но печатает старый путь.
    tmp = None if mode == 'thumb' else temp_dir(mode, url)
    if tmp:
        paths += ['-P', f'temp:{tmp}']
    # Страница плейлиста, канала или профиля Mixcloud — только первый (свежий) ролик, а не весь список.
    # Ссылку "ролик + плейлист" --no-playlist сводит к самому ролику. Альбом Bandcamp — целиком.
    playlist = [] if is_album(mode, target) else ['--no-playlist', '--playlist-items', '1']
    args = ['yt-dlp', *playlist, '--newline', '--progress',
            '--progress-template', PROGRESS,
            *paths, *mode_args(mode, target), '--', target]
    try:
        # errors='replace': один не-UTF-8 байт в выводе (имя файла, строка ffmpeg) не должен ронять наблюдение.
        proc = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                env=ENV, text=True, errors='replace', start_new_session=True)
    except FileNotFoundError:
        raise ValueError(NO_YTDLP)
    proc.stopped = None  # 'пауза' / 'отменено', если остановлен по команде
    running[job] = proc
    log.info('%s: %s %s%s → yt-dlp %d', job, mode, url, '' if target == url else f' ({target})', proc.pid)
    threading.Thread(target=watch, args=(job, proc, tmp), daemon=True).start()
    return {'holdUrl': ensure_hold_server()}


def halt(proc, why):
    """Останавливает yt-dlp вместе с ffmpeg и ждёт их выхода: после этого временные файлы свободны.
    Недокачанное остаётся во временной папке, yt-dlp продолжит с того же места."""
    proc.stopped = why
    try:
        os.killpg(proc.pid, signal.SIGTERM)
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            time.sleep(0.1)
            os.killpg(proc.pid, 0)
        os.killpg(proc.pid, signal.SIGKILL)
    except OSError:
        # Группа пуста (ESRCH) или в ней остался только вышедший, но ещё не подобранный yt-dlp:
        # на такую группу macOS отвечает EPERM, а не ESRCH.
        pass


def stop(job, why):
    proc = running.get(job)
    if proc:
        halt(proc, why)


def version(program, pattern, flag='--version'):
    """Версия программы из первой строки её вывода; программы нет или вывод не тот — None."""
    try:
        out = subprocess.run([program, flag], capture_output=True, text=True, env=ENV, timeout=30).stdout
    except (OSError, subprocess.TimeoutExpired):
        return None
    found = re.match(pattern, out)
    return found[1] if found else None


def handle(msg):
    cmd = msg.get('cmd')
    for line in msg.get('trace') or []:
        log.info('расширение: %s', line)
    if cmd != 'download':
        log.info('команда %s', cmd)
    try:
        if cmd == 'ping':
            # Карточка помощника в настройках. Без yt-dlp — ошибка, как и раньше: настройки 1.3 ждут только ytdlp.
            ytdlp = version('yt-dlp', r'(\S+)')
            if not ytdlp:
                raise ValueError(NO_YTDLP)
            result = {'ytdlp': ytdlp, 'ffmpeg': version('ffmpeg', r'ffmpeg version (\S+)', '-version'),
                      'deno': version('deno', r'deno (\S+)'), 'python': platform.python_version()}
        elif cmd == 'check_dir':
            result = {'path': resolve_dir(msg.get('dir'))}
        elif cmd == 'download':
            result = download(msg)
        elif cmd == 'pause':
            stop(msg['job'], 'пауза')
            result = {}
        elif cmd == 'cancel':
            stop(msg['job'], 'отменено')
            shutil.rmtree(temp_dir(msg.get('mode'), msg['url']), ignore_errors=True)
            result = {}
        elif cmd == 'open':
            subprocess.run(['open', resolve_dir(msg.get('dir'))], check=True)
            result = {}
        elif cmd == 'reveal':
            subprocess.run(['open', '-R', msg['path']], check=True)
            result = {}
        elif cmd == 'exists':
            # Список "Готово": файл, удалённый или перемещённый в Finder, панель показывает серым.
            result = {'exists': [os.path.exists(path) for path in msg.get('paths') or []]}
        elif cmd == 'open-log':
            # "Журнал" на карточке ошибки: Консоль показывает журнал целиком и дописывает новые строки.
            subprocess.run(['open', '-a', 'Console', LOG_FILE], check=True)
            result = {}
        else:
            raise ValueError(f'неизвестная команда: {cmd}')
        send({'reply': msg.get('reqId'), 'ok': True, **result})
    except Exception as e:
        log.info('команда %s: ошибка: %s', cmd, e)
        send({'reply': msg.get('reqId'), 'ok': False, 'error': str(e)})


def main():
    log.info('старт')
    sweep()
    try:
        while (msg := receive()) is not None:
            handle(msg)
        log.info('Firefox закрыл порт, идущих загрузок: %d', len(running))
    except BaseException:
        log.exception('помощник упал, идущих загрузок: %d', len(running))
        raise
    finally:
        hold_stop.set()
        # Порт закрыт (выход из браузера, перезагрузка расширения) или помощник упал: останавливаем
        # загрузки вместе с ffmpeg. Недокачанное остаётся во временной папке, yt-dlp докачает при повторе.
        for proc in list(running.values()):
            try:
                os.killpg(proc.pid, signal.SIGTERM)
            except OSError:  # уже вышел (ESRCH, на macOS для неподобранного — EPERM)
                pass


if __name__ == '__main__':
    main()
