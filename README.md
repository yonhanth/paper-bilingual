# 論文日英併記化Prj

Chromeで英語の論文を開くと、原文の段落の下に日本語訳を表示します。翻訳は手元のMacで行います。原文と訳文を一緒に印刷したり、ブラウザからPDFに保存したりできます。

**Built with PLaMo** · [PLaMo 3 Translate 8B（MLX 4bit）](https://huggingface.co/pfnet/plamo-3-translate-8b-MLX-4bit)

| 対応サイト | 対象ページ |
| --- | --- |
| ScienceDirect | `www.sciencedirect.com/science/article/...` |
| Taylor & Francis Online | `www.tandfonline.com/doi/full/...` |
| arXiv | `arxiv.org/html/...` |

ブラウザで閲覧できるHTML本文が対象です。PDFファイル、arXivの概要ページ、閲覧権限のない本文には対応していません。

## 必要なもの

- Apple Silicon搭載Mac、Google Chrome、Python 3.13（Homebrewなら `brew install python@3.13`）
- 8Bモデルを使う場合はメモリ16GB以上、空き容量10GB以上を推奨。モデルのダウンロードは約6.1GBです。
- 初回はライブラリのインストールにインターネット接続が必要です。動作確認環境はmacOS 27、Python 3.13です。

## 初回セットアップ

ターミナルで以下を実行します。ZIPを使う場合は展開し、README.md のあるフォルダーに移動して手順1から始めてください。

```bash
git clone https://github.com/yonhanth/paper-bilingual.git
cd paper-bilingual
```

### 1. モデルを準備する

[モデルの配布条件](https://huggingface.co/pfnet/plamo-3-translate-8b-MLX-4bit)を確認し、次の**どちらか一方**を実行してください。モデルに含まれるPythonコードを読み込むため、信頼できる配布元のものを使ってください。

**初めて使う場合**は、次のコマンドで動作確認済みの8Bモデルと依存ライブラリを取得します。

```bash
python3.13 server/setup.py
```

**取得済みのモデルを使う場合**は、下のパスを `config.json` や重みファイルが入っているフォルダーに置き換えてください。モデルのコピーや再ダウンロードは行いません。

```bash
python3.13 server/setup.py --model-dir "/path/to/plamo-3-translate-8b-MLX-4bit"
```

確認済みのモデルは [pfnet の8B MLX 4bit版](https://huggingface.co/pfnet/plamo-3-translate-8b-MLX-4bit/tree/ecace62cc598a119270019b06a0958ca8cf23698) です。GGUFや任意の言語モデルには対応していません。Python環境は `server/.venv/` に作成します。

### 2. 翻訳APIを起動してキーをコピーする

```bash
python3.13 server/manage.py start
pbcopy < server/data/api-token.txt
```

2行目はこのMacで生成したAPIキーをクリップボードにコピーします。有料APIの契約や外部サービスのキーは不要です。

### 3. Chromeに追加する

1. Chromeで `chrome://extensions` を開いて「デベロッパー モード」をオンにします。
2. 「パッケージ化されていない拡張機能を読み込む」で **extension** フォルダーを選びます。
3. 拡張機能の「論文日英併記化Prj」を開き、APIキーを貼り付けて「保存して接続確認」を押します。
4. 「接続できました」と表示されたら、対象の論文を開きます。すでに開いているページは再読み込みしてください。

## 日常の使い方

初回の翻訳時にモデルを読み込みます。画面に近い段落から訳文を挿入します。右下のパネルで一時停止や再試行ができます。印刷は翻訳完了後に ⌘P を押し、プレビューで図表と本文を確認してください。ページの構造によっては一部の段落や書誌情報を取得できないことがあります。数値や専門語、否定表現は原文と照合してください。

使い終わったら停止してメモリを解放できます。次回は起動だけで使えます。

```bash
python3.13 server/manage.py status
python3.13 server/manage.py stop
python3.13 server/manage.py start
```

セットアップ後はFinderで「MacBookで起動.command」「MacBookのAPIを停止.command」も使えます。開けない場合は上のターミナル操作を使ってください。

## 困ったとき

- **接続できない** — 起動状態を確認し、手順2でキーをコピーし直します。ポート18787を別のアプリが使用中の場合は、競合を解消してから起動してください。
- **接続できるが翻訳が始まらない** — 接続確認はモデルの読み込み前でも成功します。初回はしばらく待ち、エラーが出たら `server/server.log` とモデルの配置を確認してください。
- **モデルやフォルダーを移動した** — APIを停止して手順1をやり直します。取得済みのモデルを使う場合は新しい場所を指定してください。
- **拡張機能を更新した** — `chrome://extensions` で拡張機能を再読み込みし、論文ページも再読み込みします。旧版の設定ファイルは不要です。

## 通信と保存データ

拡張機能は対象サイトの段落を `http://127.0.0.1:18787` に送ります。画像本体やCookieは送らず、検出できた数式や画像などを識別子に置き換え、訳文に元の要素を挿入します。翻訳にクラウドAPIは使いません。

APIキーはChromeの拡張機能用ローカルストレージと `server/data/api-token.txt` に保存されます。訳文は `server/data/translations.sqlite3` に保存されます。履歴を消すにはAPI停止後にこのSQLiteファイルを削除してください。セットアップ済みフォルダーにはキーや訳文、ローカルパスが含まれるため、共有にはリポジトリのソースを使ってください。

## 開発について

yonhanth が、OpenAI Codex と Anthropic Claude Code を活用して開発しました。論文の翻訳には、手元のMacで動作するPLaMoを使います。

## 開発用テスト

Python 3.13 と Node.js 24、npm を使います。テストにモデルは不要です。

```bash
python3.13 tests/test_server.py
cd tests && npm ci && npm test
```

## ライセンス

コードは [MIT License](LICENSE) です。モデルは同梱していません。利用にあたっては配布元のPLaMoコミュニティライセンス契約を確認してください。論文や訳文の利用・共有には、各出版社や著者の利用条件が適用されます。
