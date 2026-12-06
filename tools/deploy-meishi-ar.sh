#!/bin/bash
# tools/deploy-meishi-ar.sh — demos/meishi-ar を antymark.com/demo/meishi-ar/ に置く（Mac mini で実行）
#
#   tools/deploy-meishi-ar.sh -n     # 試し（rsync --dry-run。サーバーは変わらない）
#   tools/deploy-meishi-ar.sh        # 本番
#   DELETE=1 tools/deploy-meishi-ar.sh   # 置き場にだけある古いファイルも消す（demo/meishi-ar の中だけ）
#
# 1. 配る前の検査（必要なファイル・QR の読み取り・JS の構文・外のフォルダへの参照）
# 2. demos/meishi-ar を ssh heteml の demo/meishi-ar へ rsync（make/・README.md・p/*/src/ は送らない）
# 3. /demo/ の一覧（demos.json）に 1 件足す。既にあれば何もしない。変える前にサーバーの公開領域外へ控えを取る
#    （~/removed_from_web_<日付>/meishi_ar/。一覧の index.html は demos.json を cache:no-store で読むので触らない）
# 確認は公開 URL をヘッドレス Chrome で開いて行う（make/e2e-check.mjs・check-intro.mjs。README）。
#
# 上の階層（demo/ 直下の index.html・.htaccess、サイト直下）は変えない。
# GLB などの種類（Content-Type）が合わず読めないときだけ、demo/meishi-ar/.htaccess を足す（2026-12-06 は不要だった）。
set -euo pipefail
cd "$(dirname "$0")/.."
SRC=demos/meishi-ar
DEST_HOST=${DEST_HOST:-heteml}
# heteml 上で https://antymark.com/demo/meishi-ar/ に当たるディレクトリ（2026-12-06 に ssh で確認）
DEST_DIR=${DEST_DIR:-/home/users/2/antymark/web/antymark/demo/meishi-ar}
LIST=/home/users/2/antymark/web/antymark/demo/demos.json
STAMP=$(date +%Y%m%d)
BACKUP=/home/users/2/antymark/removed_from_web_$STAMP/meishi_ar

case "$DEST_DIR" in
  /*/demo/meishi-ar) ;;
  *) echo "ERROR: DEST_DIR は /.../demo/meishi-ar の形にしてください: $DEST_DIR" >&2; exit 1 ;;
esac
DRY=()
[ "${1:-}" = "-n" ] && DRY=(--dry-run)

echo "== 1. 検査"
missing=0
for f in index.html app.js style.css vendor/engine/xr.js vendor/engine/xr-tracking.js \
         vendor/three/three.module.min.js vendor/three/addons/loaders/GLTFLoader.js \
         vendor/xrextras/xrextras.js vendor/attribution.js; do
  [ -f "$SRC/$f" ] || { echo "ERROR: missing $f" >&2; missing=1; }
done
for d in "$SRC"/p/*/; do
  for f in index.html person.json card.png chara.glb script.json contact.vcf \
           print-a4-color.pdf print-a4-mono.pdf print-l.jpg; do
    [ -f "$d$f" ] || { echo "ERROR: missing $d$f" >&2; missing=1; }
  done
  grep -q 'noindex' "$d/index.html" || { echo "ERROR: $d/index.html に noindex がありません" >&2; missing=1; }
  ~/.venvs/flowar/bin/python -I "$SRC/make/verify-qr.py" "$d" || missing=1
done
grep -q 'noindex' "$SRC/index.html" && { echo "ERROR: 入口ページに noindex が付いています" >&2; missing=1; }
node --input-type=module --check < "$SRC/app.js" || missing=1
# demos/meishi-ar の外（../../../ 以上）を参照していたら置き場で 404 になる
if grep -nE '\.\./\.\./\.\./' "$SRC"/index.html "$SRC"/p/*/index.html; then
  echo "ERROR: demos/meishi-ar の外を参照しているページがあります（上の行）" >&2; missing=1
fi
[ $missing -eq 0 ] || exit 1

echo "== 2. $SRC -> $DEST_HOST:$DEST_DIR ${DRY[*]:-}"
DEL=()
[ "${DELETE:-}" = "1" ] && DEL=(--delete)
[ ${#DRY[@]} -gt 0 ] || ssh "$DEST_HOST" "mkdir -p '$DEST_DIR'"
rsync -rltz ${DRY[@]+"${DRY[@]}"} ${DEL[@]+"${DEL[@]}"} \
  --exclude '/make/' --exclude '/README.md' --exclude '/p/*/src/' --exclude '.DS_Store' --exclude 'node_modules' \
  -e ssh "$SRC/" "$DEST_HOST:$DEST_DIR/"

if [ ${#DRY[@]} -gt 0 ]; then
  echo "(dry-run なので一覧の更新は省略)"
  exit 0
fi
# 既存のデモと同じ権限（フォルダ 705・ファイル 604）にそろえる（demo/meishi-ar の中だけ）
ssh "$DEST_HOST" "find '$DEST_DIR' -type d -exec chmod 705 {} + && find '$DEST_DIR' -type f -exec chmod 604 {} +"

echo "== 3. /demo/ の一覧に 1 件（既にあれば何もしない）"
ssh "$DEST_HOST" "LIST='$LIST' BACKUP='$BACKUP' python3 -" <<'PY'
import json, os, shutil
path, backup = os.environ['LIST'], os.environ['BACKUP']
s = open(path, encoding='utf-8').read()
items = json.loads(s)
url = 'https://antymark.com/demo/meishi-ar/'
if any(i.get('url') == url for i in items):
    print('一覧には既にある（変更なし）:', len(items), '件')
else:
    # 書式は既存と同じ（indent 2・日本語そのまま・末尾改行）。元の書式を再現できることを先に確かめる
    assert json.dumps(items, ensure_ascii=False, indent=2) + '\n' == s, '既存の書式を再現できない'
    os.makedirs(backup, exist_ok=True)
    shutil.copy2(path, os.path.join(backup, 'demos.json.before'))
    shutil.copy2(os.path.join(os.path.dirname(path), 'index.html'), os.path.join(backup, 'index.html.before'))
    entry = {
        'id': 'meishi-ar', 'section': 'works', 'name': 'しゃべる名刺（名刺ARキャラ）',
        'description': '名刺のQRを読んでスマホをかざすと、名刺の上に本人のキャラクターが現れて自己紹介するWebAR。アプリのインストールは要りません。',
        'url': url, 'updated': '2026-12-06',
    }
    # works の先頭のかたまり（id のアルファベット順）の中の位置に入れる。表示は updated の新しい順なので並びは見た目に影響しない
    at = next(k for k, i in enumerate(items) if i['section'] == 'works' and i['id'] > 'meishi-ar')
    items.insert(at, entry)
    tmp = path + '.tmp'
    open(tmp, 'w', encoding='utf-8').write(json.dumps(items, ensure_ascii=False, indent=2) + '\n')
    os.chmod(tmp, os.stat(path).st_mode & 0o777)
    os.replace(tmp, path)
    print('一覧に追加:', len(items) - 1, '->', len(items), '件。控え:', backup)
PY

echo
echo "公開 URL:"
echo "  入口   https://antymark.com/demo/meishi-ar/"
for d in "$SRC"/p/*/; do echo "  人物   https://antymark.com/demo/meishi-ar/p/$(basename "$d")/"; done
echo "  一覧   https://antymark.com/demo/"
