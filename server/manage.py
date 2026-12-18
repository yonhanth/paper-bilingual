"""Explicit start/stop for the local paragraph API; data is retained."""
from pathlib import Path
import argparse
import fcntl
import json
import os
import signal
import subprocess
import time
import urllib.request

ROOT = Path(__file__).resolve().parent
PORT = 18787


def info():
    path = ROOT / 'installation.json'
    if not path.exists():
        raise RuntimeError('モデルの準備がまだ完了していません。')
    return json.loads(path.read_text())


def health():
    try:
        token = (ROOT / 'data/api-token.txt').read_text().strip()
        req = urllib.request.Request(f'http://127.0.0.1:{PORT}/health', headers={'Authorization':'Bearer ' + token})
        with urllib.request.urlopen(req, timeout=2) as response:
            return json.load(response)
    except (OSError, ValueError):
        return None


def listeners():
    result = subprocess.run(['/usr/sbin/lsof','-nP','-t',f'-iTCP:{PORT}','-sTCP:LISTEN'], capture_output=True, text=True)
    return sorted(set(int(pid) for pid in result.stdout.split()))


def owns(pid):
    result = subprocess.run(['/bin/ps','-p',str(pid),'-o','command='], capture_output=True, text=True)
    return str(ROOT / 'server.py') in result.stdout


def start():
    installed = info()
    pids = listeners()
    if pids and not all(owns(pid) for pid in pids):
        raise RuntimeError('ポート18787は別のアプリが使用中です。')
    current = health() if pids else None
    if current and current.get('model') == installed['model']:
        print('翻訳APIは起動済みです。')
        return
    if pids:
        raise RuntimeError('翻訳APIを一度停止してから起動してください。')
    if not Path(installed['model']).is_dir():
        raise RuntimeError('モデルが見つかりません。セットアップをやり直してください。')
    with (ROOT / 'server.log').open('ab') as log:
        process = subprocess.Popen(
            [str(ROOT / '.venv/bin/python'), str(ROOT / 'server.py'),
             '--model', installed['model'], '--data', str(ROOT / 'data'), '--port', str(PORT)],
            cwd=ROOT, env=dict(os.environ, HF_HOME=str(ROOT / '.hf-cache'),
                               HF_HUB_OFFLINE='1', PYTHONDONTWRITEBYTECODE='1'),
            stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True,
        )
    (ROOT / 'server.pid').write_text(str(process.pid))
    for _ in range(60):
        current = health()
        if current and current.get('model') == installed['model']:
            print('翻訳APIを起動しました。論文ページの「再試行」を押してください。')
            print('モデルは最初の翻訳時に読み込みます。使い終わったら停止用ファイルで終了できます。')
            return
        if process.poll() is not None:
            raise RuntimeError('APIが終了しました。server.logを確認してください。')
        time.sleep(.25)
    raise RuntimeError('APIの起動を確認できませんでした。server.logを確認してください。')


def stop():
    pids = listeners()
    if not pids:
        print('翻訳APIは停止しています。')
        return
    if not all(owns(pid) for pid in pids):
        raise RuntimeError('このサーバー以外がポートを使用しています。変更しませんでした。')
    for pid in pids:
        os.kill(pid, signal.SIGTERM)
    for _ in range(50):
        if not listeners():
            (ROOT / 'server.pid').unlink(missing_ok=True)
            print('翻訳APIを停止しました。処理メモリを解放し、モデルと訳文は保持します。')
            return
        time.sleep(.1)
    raise RuntimeError('停止を確認できませんでした。プロセスを確認してください。')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['start','stop','status'])
    args = parser.parse_args()
    with (ROOT / '.manage.lock').open('w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if args.action == 'start': start()
        elif args.action == 'stop': stop()
        else:
            pids = listeners()
            current = health() if pids and all(owns(pid) for pid in pids) else None
            if current and current.get('model') == info()['model']:
                print('翻訳API: 起動中')
            else:
                print('翻訳API: 停止中')


if __name__ == '__main__':
    try: main()
    except (RuntimeError, OSError) as error:
        raise SystemExit(str(error))
