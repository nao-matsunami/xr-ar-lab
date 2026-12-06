# meishi-ar — しゃべる名刺（名刺ARキャラ）

名刺の QR をスマホで読み → 開いたページで「開始」→ 名刺にかざすと、名刺の上に 3D キャラクターが立ち、
手を振る → 音声＋字幕で自己紹介 → お辞儀 をする WebAR。2026-12-06 作成・同日 antymark.com に設置。

- **正式な置き場所**: https://antymark.com/demo/meishi-ar/ （入口。/demo/ の一覧に works として掲載）
  - 見本の人物ページ（QR の飛び先）: https://antymark.com/demo/meishi-ar/p/sample-mizuno/ （noindex）
  - 設置: `tools/deploy-meishi-ar.sh`（Mac mini。`-n` で試し）
- GitHub Pages の https://nao-matsunami.github.io/xr-ar-lab/demos/meishi-ar/ も同じ中身で動く（入口に正式な置き場所の案内が出る）
- 人物・店舗・連絡先はすべて架空。電話は `000-0000-0000`、URL は example.com

## 構成（共有部分と人ごとのフォルダ）

| 場所 | 中身 |
|---|---|
| `index.html` | 入口ページ（説明・見本へのリンク・印刷用データ）。noindex は付けない |
| `app.js` / `style.css` / `vendor/` | 全員で共有する本体・見た目・エンジン（MIT 版・画像ターゲットのみ）。画面の部品は app.js が組み立てる |
| `p/<id>/index.html` | 人ごとの薄いページ（noindex。title だけ人ごと） |
| `p/<id>/person.json` | ページが読む設定（名刺の寸法・表示名・ファイル名・QR の URL）。make-card.mjs が作る |
| `p/<id>/card.png` | 名刺画像＝認識ターゲット（1200x725・QR 入り）。`card-print.png` は印刷用 300dpi、`card-mono.png` は白黒版 |
| `p/<id>/chara.glb` / `script.json` / `audio/` / `contact.vcf` | キャラ・台本・音声・連絡先 |
| `p/<id>/print-a4-color.pdf` / `print-a4-mono.pdf` / `print-l.jpg` | 印刷用（実寸 4 枚・切り取り目印／L 判 1 枚） |
| `p/<id>/src/` | 名刺の元（`card.config.json`・`photo.jpg`）。公開先には送らない |

### 2 人目を足す

1. `cp -R p/sample-mizuno p/<id>`（id は英小文字とハイフン）
2. `p/<id>/src/card.config.json` の `id`・氏名・店名・連絡先・`qrUrl`（…/meishi-ar/p/<id>/）を書き換え、`src/photo.jpg` を差し替える
3. `p/<id>/script.json` の台本と予約 URL を書き換え、`p/<id>/index.html` の title を直す
4. `cd make && ./build-person.sh <id> --audio`（名刺・QR・印刷用・音声を作り、QR が読めるか検査。キャラも替えるなら `--model`）
5. `tools/deploy-meishi-ar.sh` で設置 → `https://antymark.com/demo/meishi-ar/p/<id>/` を開いて確認

## 動き

- 「開始」で音声を解禁（Web Audio を操作内で resume）し、カメラを起動（XR8.run）
- 認識 → 0.4 秒で拡大して登場（名刺の右半分・高さは名刺の短辺 ×1.2・足元に丸い影）
- 立ち方（2026-12-06 修正。`app.js` の `updatePose`・定数 `MIN_VIEW_DEG`）:
  - 名刺を斜めから見ているとき（名刺の法線と「足元→カメラ」のなす角が 45 度以上）は名刺に垂直に立つ
  - 正面・真上に近いときは、上方向を「画面の上を名刺の面に投影した向き」へ倒し、上方向と視線のなす角を 45 度に保つ
    （頭頂部だけが見える状態を避ける）。上方向は 0.2 秒でならす。体は上方向の軸まわりでカメラ側を向く
  - 倒れるほど足元を画面の下側の縁へ寄せる（顔写真と氏名を隠しにくい位置）。影は倒れると薄くなって消える
  - 端末の傾きセンサーは使わない（iPhone で許可の確認が増えるため）
- `script.json` の台本を 1 行ずつ。音声が終わったら次の行（音声が無い行は文字数から時間を決める）。動作の切り替えは 0.3 秒のクロスフェード。
  最後の行だけはお辞儀が終わるのも待つ
- 見失ったら音声と動作を止めてキャラを隠す。再認識したら止めた行の頭から
- 終了後は待機動作に戻り「予約する（ダミー）」「連絡先を保存（架空の vCard）」「もう一度」
- 字幕は DOM（画面下に固定・白文字に半透明の黒帯・2 行まで）。口パクは作らない
- `?debug` で右上に fps・認識までの時間・読み込み量、名刺の枠を表示
- **カメラが使えないとき**（パソコンで開いた・カメラを許可しなかった・非対応の端末）は、同じ URL で名刺画像・自己紹介の文章・
  「音声で聞く」・「予約する」「連絡先を保存」を出す（QR を行き止まりにしない）。パソコンでは「この端末のカメラで試す」から AR も始められる。
  `?ar` でパソコンでも開始画面、`?intro` でスマホでもカメラなしの表示（確認用）

## 作り直し

```bash
cd demos/meishi-ar/make && npm install            # node_modules はコミットしない
./build-person.sh sample-mizuno [--audio] [--model]   # まとめて（下の 4 つ＋QR の読み取り検査）
node card/make-card.mjs ../p/<id>                 # 名刺 PNG 2 種（QR 入り）・contact.vcf・person.json
./make-audio.sh ../p/<id> [声] [速さ]               # script.json の各行を say で m4a に
MEISHI_OUT=../p/<id>/chara.glb node build-character.mjs   # キャラ GLB（下記の素材が要る）
node print/make-print.mjs ../p/<id>               # 白黒版の名刺・A4 PDF 2 種・L 判 JPG（card-print.png から）
~/.venvs/flowar/bin/python -I verify-qr.py ../p/<id>   # 画面用・印刷用・PDF の QR が URL どおり読めるか
```

キャラの素材（リポジトリには入れない）:
- 人物: Mac mini の `~/ai-workspace/claude/projects/meishi-ar/meshy-pro/character-pro-rigged.glb`
  （2026-12-06。11 月と同じ入力画像 character-front.png から Meshy 7.5 で生成・ライセンス「プライベート」を生成前に画面で確認・
  1 万面にリメッシュ・自動リグ（顎と股間のマーカーを手で補正）・プリセット「片手を振る」を追加して GLB（Mixamo 骨格）で取得。
  手を振る動作 Wave_One_Hand はこれに入っているものをそのまま使う）
- 前のモデル（11/02 に Free で生成・CC BY 4.0）の GLB は `~/ai-workspace/claude/projects/meishi-ar/backup/` に控えとして置いている
- 動作: Mixamo の FBX 4 本（X Bot に当てて FBX Binary / With Skin / 30fps で取得）を Mac mini の
  `~/ai-workspace/claude/projects/meishi-ar/motions/` に置く。生データは再配布しない
  （Breathing Idle / Talking: General Conversation / Talking: Asking A Question With One Hand / Quick Formal Bow）
- 移植は 11/05 の `mocap-trial-2026-11-05/retarget-mixamo.mjs` と同じ方式（T ポーズ同士でワールド回転の差を移す。対応の無い補助骨 9 本は基準姿勢）

## 確認（Mac でヘッドレス）

```bash
python3 -m http.server 8820 --bind 127.0.0.1 &        # リポジトリ直下で
~/.venvs/flowar/bin/python demos/meishi-ar/make/render-fake-camera.py demos/meishi-ar/p/sample-mizuno/card.png /tmp/card.y4m
cd demos/meishi-ar/make
node check-character.mjs http://127.0.0.1:8820 /tmp/sheet.png            # 動作の一覧（目視）
U=http://127.0.0.1:8820/demos/meishi-ar/p/sample-mizuno/   # 公開先の確認なら https://antymark.com/demo/meishi-ar/p/sample-mizuno/
node e2e-check.mjs $U /tmp/card.y4m /tmp/out      # スマホとして開き 認識→登場→台本→見失い/再開→終了
node check-intro.mjs $U /tmp/out                  # カメラなしの表示（パソコン／カメラ不許可）
# 立ち方: 角度を固定した偽カメラで撮る（FAKE_TILT=0 真上・正面 / FAKE_BG=screen 画面に表示した名刺 / FAKE_ROLL=35 スマホを回して持つ）
FAKE_TILT=0 FAKE_SEC=10 ~/.venvs/flowar/bin/python render-fake-camera.py ../p/sample-mizuno/card.png /tmp/top.y4m
node check-pose.mjs $U /tmp/top.y4m /tmp/out pose-top 3
```

実測で分かったこと（2026-12-06、ヘッドレス Chrome＋偽カメラ）:
- 偽カメラを縦長（480x800）にすると認識しなかった。横長 640x480 なら認識する
- 名刺を 42 度傾けた映像からは初回認識できなかった。20 度で認識させてから傾けると追従は続く。実機での角度の許容は未確認
- 立ち方の修正後: 斜め 45 度（足元から見て 42 度）で倒れ 3 度＝ほぼ垂直に立つ。真上・画面の正面からでは倒れ 48〜51 度で正面が見える。
  スマホを 35 度回して持っても頭は画面の上を向く
- 白黒版の名刺（`card-mono.png` を写した偽カメラ）も認識する。認識までの時間は 3 回ずつで白黒 1.16〜1.21 秒・カラー 1.27〜1.31 秒
  （偽カメラは 1 秒目から名刺が映る）。台本・見失い・再開も通った。紙に刷ったときの濃さ・にじみは未確認
- モデル差し替え後（Meshy Pro・プライベート）: GLB 1.9MB（前 2.9MB）・初回の読み込み 約 8.3MB（圧縮なしの値）。台本・見失い・再開・終了ボタンと立ち方 3 種は前と同じ結果
