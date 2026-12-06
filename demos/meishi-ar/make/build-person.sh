#!/bin/bash
# make/build-person.sh — 人ごとのフォルダ p/<id>/ の生成物をまとめて作り直し、QR を検査する
#
#   cd demos/meishi-ar/make && ./build-person.sh <id> [--audio] [--model]
#     名刺 PNG・vCard・person.json → 印刷用（A4 カラー/白黒・L 判・白黒版）→ QR の読み取り検査
#     --audio  script.json から仮音声（say）も作り直す
#     --model  キャラ GLB も作り直す（MEISHI_SRC_GLB の元モデルと Mixamo の FBX が要る。README 参照）
# 入力は p/<id>/src/card.config.json・src/photo.jpg・script.json。npm install 済みであること。
set -euo pipefail
cd "$(dirname "$0")"
ID=${1:?id を指定してください（例: sample-mizuno）}
DIR=../p/$ID
[ -f "$DIR/src/card.config.json" ] || { echo "ERROR: $DIR/src/card.config.json がありません" >&2; exit 1; }
[ -f "$DIR/script.json" ] || { echo "ERROR: $DIR/script.json がありません" >&2; exit 1; }
shift
for opt in "$@"; do
  case $opt in
    --audio) ./make-audio.sh "$DIR" ;;
    --model) MEISHI_OUT="$DIR/chara.glb" node build-character.mjs ;;
    *) echo "ERROR: 知らない指定 $opt" >&2; exit 1 ;;
  esac
done
node card/make-card.mjs "$DIR"
node print/make-print.mjs "$DIR"
~/.venvs/flowar/bin/python -I verify-qr.py "$DIR"
