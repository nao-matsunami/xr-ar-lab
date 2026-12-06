#!/bin/bash
# make/make-audio.sh — script.json の各セリフを macOS の say（日本語の声）で仮音声にする
# 1セリフ1ファイル。AAC（m4a・モノラル・48kbps）にして iOS Safari / Android Chrome で再生できる形にする。
# 後で本番の音声に差し替える前提なので作り込みはしない。
#   使い方: demos/meishi-ar/make/make-audio.sh <p/<id> のフォルダ> [声=Kyoko] [速さ(語/分)=190]
set -euo pipefail
DIR=$(cd "${1:?p/<id> のフォルダを指定してください}" && pwd)
VOICE=${2:-Kyoko}
RATE=${3:-190}
TMP=$(mktemp -d)
python3 - "$DIR/script.json" > "$TMP/lines.tsv" <<'PY'
import json, sys
for l in json.load(open(sys.argv[1]))['lines']:
    if l.get('audio'):
        print(l['audio'] + '\t' + l['text'])
PY
# 固有名詞の照合（台本の最初の行に名刺の姓が入っているか）
FAMILY=$(python3 -c "import json;print(json.load(open('$DIR/src/card.config.json'))['familyName'])")
head -1 "$TMP/lines.tsv" | grep -q "$FAMILY" || { echo "台本1行目に名刺の姓「$FAMILY」がありません" >&2; exit 1; }
while IFS=$'\t' read -r out text; do
  mkdir -p "$DIR/$(dirname "$out")"
  say -v "$VOICE" -r "$RATE" -o "$TMP/a.aiff" "$text"
  afconvert -f m4af -d aac -b 48000 -c 1 "$TMP/a.aiff" "$DIR/$out"
  printf '%s  %s bytes  %ss  %s\n' "$out" "$(stat -f %z "$DIR/$out")" \
    "$(afinfo "$DIR/$out" | awk '/estimated duration/{printf "%.2f", $3}')" "$text"
done < "$TMP/lines.tsv"
rm -r "$TMP"
