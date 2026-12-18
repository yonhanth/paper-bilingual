#!/bin/zsh
cd "${0:A:h}" || exit 1
if [[ ! -x ./server/.venv/bin/python ]]; then
  echo "先に README のセットアップを行ってください。"
  read 'reply?Enterで閉じる'
  exit 1
fi
./server/.venv/bin/python server/manage.py start
echo ""
read 'reply?Enterで閉じる'
