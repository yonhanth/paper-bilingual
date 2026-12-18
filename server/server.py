"""Local paragraph translation API. All inference stays on the serving Mac."""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import secrets
import sqlite3
import threading
import time
import uuid

MARKER = re.compile(r"⟦PB\d+⟧")
SPECIAL = re.compile(r"<\|plamo:[^>]*\|>")


def split_text(text: str, limit: int = 1000) -> list[str]:
    """Bound generation size without splitting protected math markers."""
    pieces = re.split(r"(?<=[.!?;])\s+|\n+", text)
    chunks, current = [], ""
    for piece in pieces:
        if not piece.strip():
            continue
        # Sentences without punctuation still need a hard size bound.
        units = re.findall(r"⟦PB\d+⟧|\S+\s*", piece)
        for unit in units:
            if len(unit) > limit:
                if current:
                    chunks.append(current.strip())
                    current = ""
                chunks.extend(unit[i:i + limit] for i in range(0, len(unit), limit))
            elif current and len(current) + len(unit) + 1 > limit:
                chunks.append(current.strip())
                current = unit
            else:
                current += (" " if current and not current[-1].isspace() else "") + unit
    if current.strip():
        chunks.append(current.strip())
    return chunks


class MLXTranslator:
    def __init__(self, model_path: str):
        self.path = model_path
        self.model = self.tokenizer = None

    def raw(self, text: str) -> str:
        # Executed exclusively on one inference thread, including initial load.
        from mlx_lm import load, stream_generate
        from mlx_lm.sample_utils import make_sampler
        if self.model is None:
            self.model, self.tokenizer = load(
                self.path, trust_remote_code=True,
                tokenizer_config={"trust_remote_code": True},
            )
        safe = SPECIAL.sub("", text)
        prompt = self.tokenizer.apply_chat_template(
            [{"role": "user", "content": safe}], source_lang="en", target_lang="ja",
            form="plain", add_generation_prompt=True, tokenize=False,
        )
        parts, finish = [], None
        for response in stream_generate(
            self.model, self.tokenizer, prompt=prompt,
            max_tokens=2048, sampler=make_sampler(temp=0),
        ):
            parts.append(response.text)
            finish = getattr(response, "finish_reason", None)
        if finish == "length":
            raise RuntimeError("訳文が出力上限に達しました。原文を短くして再試行してください。")
        out = SPECIAL.sub("", "".join(parts)).strip()
        if not out:
            raise RuntimeError("モデルから空の訳文が返されました。")
        return out


class App:
    def __init__(self, model: str, directory: Path, translator=None):
        directory.mkdir(parents=True, exist_ok=True)
        self.model = model
        # Invalidate translations when a local checkpoint is replaced in place.
        files = sorted(p for p in Path(model).glob("*") if p.is_file())
        self.identity = json.dumps([(p.name, p.stat().st_size, p.stat().st_mtime_ns) for p in files])
        self.translator = translator or MLXTranslator(model)
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="inference")
        self.lock = threading.Lock()
        self.jobs = {}
        self.pending = {}
        self.db = sqlite3.connect(directory / "translations.sqlite3", check_same_thread=False)
        self.db.execute("CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, translation TEXT NOT NULL, created REAL NOT NULL)")
        self.db.commit()

    def key(self, text):
        return hashlib.sha256(("pb-v1\0" + self.model + self.identity + "\0" + text).encode()).hexdigest()

    def submit(self, text):
        key = self.key(text)
        with self.lock:
            cached = self.db.execute("SELECT translation FROM cache WHERE key=?", (key,)).fetchone()
            if cached:
                return {"status": "done", "translation": cached[0], "cached": True}
            if key in self.pending:
                return {"status": "pending", "job_id": self.pending[key]}
            now = time.time()
            for job_id, item in list(self.jobs.items()):
                if item["status"] != "pending" and now - item["updated"] > 3600:
                    self.jobs.pop(job_id)
            if len(self.pending) >= 64:
                raise OverflowError("翻訳待ちが多いため、少し待ってください。")
            job_id = uuid.uuid4().hex
            self.jobs[job_id] = {"status": "pending", "updated": now}
            self.pending[key] = job_id
        self.pool.submit(self.translate, job_id, key, text)
        return {"status": "pending", "job_id": job_id}

    def translate(self, job_id, key, text):
        try:
            outputs = []
            for chunk in split_text(text):
                translated = self.translator.raw(chunk)
                markers = MARKER.findall(chunk)
                if sorted(MARKER.findall(translated)) != sorted(markers):
                    # Never lose math silently: translate prose around immutable markers.
                    pieces, offset = [], 0
                    for match in MARKER.finditer(chunk):
                        prose = chunk[offset:match.start()].strip()
                        if prose:
                            pieces.append(self.translator.raw(prose))
                        pieces.append(match.group())
                        offset = match.end()
                    prose = chunk[offset:].strip()
                    if prose:
                        pieces.append(self.translator.raw(prose))
                    translated = " ".join(pieces)
                if sorted(MARKER.findall(translated)) != sorted(markers):
                    raise RuntimeError("数式・参照番号の対応を保持できませんでした。")
                outputs.append(translated)
            translation = "\n".join(outputs)
            with self.lock:
                self.db.execute("INSERT OR REPLACE INTO cache VALUES (?,?,?)", (key, translation, time.time()))
                self.db.commit()
                self.jobs[job_id] = {"status": "done", "translation": translation, "cached": False, "updated": time.time()}
        except Exception as exc:
            # Do not expose paths, tokens or source text from arbitrary exception strings.
            with self.lock:
                self.jobs[job_id] = {"status": "error", "error": str(exc) if isinstance(exc, RuntimeError) else "翻訳処理に失敗しました。サーバーログを確認してください。", "updated": time.time()}
            print(f"translation_error type={type(exc).__name__}", flush=True)
        finally:
            with self.lock:
                self.pending.pop(key, None)


def handler_for(app, token):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            # Request bodies and headers (including tokens) are never logged.
            return

        def send(self, status, payload):
            body = json.dumps(payload, ensure_ascii=False).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def authorized(self):
            value = self.headers.get("Authorization", "")
            if not secrets.compare_digest(value, "Bearer " + token):
                self.send(401, {"error": "APIキーが一致しません。拡張機能の設定を確認してください。"})
                return False
            return True

        def do_GET(self):
            if not self.authorized():
                return
            if self.path == "/health":
                with app.lock:
                    waiting = len(app.pending)
                self.send(200, {"ok": True, "model": app.model, "queued": waiting, "api_version": 1})
            elif re.fullmatch(r"/jobs/[0-9a-f]{32}", self.path):
                with app.lock:
                    item = app.jobs.get(self.path.rsplit("/", 1)[1])
                    result = dict(item) if item else None
                self.send(200 if result else 404, result or {"error": "翻訳ジョブが見つかりません。再試行してください。"})
            else:
                self.send(404, {"error": "Not found"})

        def do_POST(self):
            if not self.authorized():
                return
            if self.path != "/translate":
                self.send(404, {"error": "Not found"})
                return
            try:
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 65536:
                    raise ValueError("本文のサイズが上限を超えています。")
                data = json.loads(self.rfile.read(size))
                text = data.get("text")
                if not isinstance(text, str) or not 1 <= len(text.strip()) <= 16000:
                    raise ValueError("本文は1〜16000文字で指定してください。")
                if not re.search(r"[A-Za-z]", text):
                    raise ValueError("英語の本文が含まれていません。")
                result = app.submit(text.strip())
                self.send(200 if result["status"] == "done" else 202, result)
            except (ValueError, TypeError, AttributeError) as exc:
                self.send(400, {"error": str(exc)})
            except OverflowError as exc:
                self.send(429, {"error": str(exc)})
    return Handler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", required=True, help="Local directory containing the official MLX model")
    parser.add_argument("--port", type=int, default=18787)
    parser.add_argument("--data", type=Path, default=Path(__file__).parent / "data")
    args = parser.parse_args()
    args.data.mkdir(parents=True, exist_ok=True)
    token_file = args.data / "api-token.txt"
    if not token_file.is_file():
        raise SystemExit("APIキーがありません。先に server/setup.py を実行してください。")
    token = token_file.read_text().strip()
    if len(token) < 24:
        raise SystemExit("Invalid API token")
    app = App(str(Path(args.model).resolve()), args.data)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), handler_for(app, token))
    server.daemon_threads = True
    print(f"paper-bilingual listening=127.0.0.1:{args.port} model={args.model}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        app.pool.shutdown(wait=True)


if __name__ == "__main__":
    main()
