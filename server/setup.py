"""Set up the local PLaMo translation API on Apple Silicon."""
import argparse
import json
import os
from pathlib import Path
import platform
import secrets
import subprocess
import sys
import venv

ROOT = Path(__file__).resolve().parent
REPO = "pfnet/plamo-3-translate-8b-MLX-4bit"
TESTED_REVISION = "ecace62cc598a119270019b06a0958ca8cf23698"


def validate_model(directory):
    required = ["config.json", "tokenizer_config.json", "chat_template.jinja",
                "modeling_plamo_mlx.py", "tokenization_plamo.py", "tokenizer.jsonl"]
    index = directory / "model.safetensors.index.json"
    if index.is_file():
        required.extend(set(json.loads(index.read_text())["weight_map"].values()))
    else:
        required.append("model.safetensors")
    for name in required:
        path = directory / name
        if not path.is_file() or not path.stat().st_size:
            raise ValueError(f"モデルのファイルが見つからないか空です。{path}")
    if json.loads((directory / "config.json").read_text()).get("model_type") != "plamo3":
        raise ValueError("PLaMo 3 Translate の MLX 版を指定してください。")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-dir", type=Path, help="取得済みの信頼できる PLaMo 3 Translate MLX フォルダー")
    args = parser.parse_args()
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        raise SystemExit("Apple Silicon の Mac が必要です。")
    if sys.version_info[:2] != (3, 13):
        raise SystemExit("python3.13 server/setup.py で実行してください。")
    model = args.model_dir.expanduser().resolve() if args.model_dir else ROOT / "models" / REPO.split("/")[-1]
    if args.model_dir:
        validate_model(model)
    env = ROOT / ".venv"
    python = env / "bin/python"
    if not python.exists():
        venv.create(env, with_pip=True)
    process_env = dict(os.environ, PIP_CACHE_DIR=str(ROOT / ".pip-cache"), HF_HOME=str(ROOT / ".hf-cache"))
    subprocess.run([python, "-m", "pip", "install", "-r", ROOT / "requirements-lock.txt"],
                   env=process_env, check=True)
    if not args.model_dir:
        download = """from huggingface_hub import snapshot_download
import sys
snapshot_download(repo_id=sys.argv[1], revision=sys.argv[2], local_dir=sys.argv[3],
                  ignore_patterns=['*.md', 'figures/*'])
"""
        subprocess.run([python, "-c", download, REPO, TESTED_REVISION, model], env=process_env, check=True)
        validate_model(model)
    data = ROOT / "data"
    data.mkdir(mode=0o700, exist_ok=True)
    token = data / "api-token.txt"
    if not token.exists():
        with os.fdopen(os.open(token, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as file:
            file.write(secrets.token_urlsafe(32))
    token.chmod(0o600)
    installation = {"model": str(model), "revision": None if args.model_dir else TESTED_REVISION}
    (ROOT / "installation.json").write_text(json.dumps(installation, indent=2))
    print("準備が完了しました。起動するには python3.13 server/manage.py start を実行してください。")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        raise SystemExit(f"セットアップに失敗しました。{error}")
