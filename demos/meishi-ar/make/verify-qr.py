#!/usr/bin/env python3
"""
書き出した名刺画像・印刷用データの QR を読み、URL が期待どおりかを確かめる。

  ~/.venvs/flowar/bin/python -I demos/meishi-ar/make/verify-qr.py demos/meishi-ar/p/<id>

期待する URL は p/<id>/person.json の qr.url。読む対象:
  card.png（画面用）/ card-print.png（印刷用）/ card-mono.png（白黒）/ print-l.jpg（L 判）/
  print-a4-color.pdf・print-a4-mono.pdf（macOS の qlmanage で 300dpi 相当に画像化し、4 枚すべて）
1 つでも読めない・URL が違うときは終了コード 1。OpenCV（cv2）が要る（~/.venvs/flowar に入っている）。
"""
import json
import os
import subprocess
import sys
import tempfile

import cv2

folder = os.path.abspath(sys.argv[1])
expected = json.load(open(os.path.join(folder, 'person.json')))['qr']['url']
det = cv2.QRCodeDetector()


def decode_all(img):
    ok, texts, _, _ = det.detectAndDecodeMulti(img)
    found = [t for t in (texts if ok else []) if t]
    if not found:
        t, _, _ = det.detectAndDecode(img)
        found = [t] if t else []
    return found


results = []
for name, want in [('card.png', 1), ('card-print.png', 1), ('card-mono.png', 1), ('print-l.jpg', 1)]:
    img = cv2.imread(os.path.join(folder, name))
    results.append((name, want, decode_all(img)))

with tempfile.TemporaryDirectory() as tmp:
    for name in ['print-a4-color.pdf', 'print-a4-mono.pdf']:
        # A4 幅 2480px ≒ 300dpi
        subprocess.run(['qlmanage', '-t', '-s', '2480', '-o', tmp, os.path.join(folder, name)],
                       check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        img = cv2.imread(os.path.join(tmp, name + '.png'))
        h = img.shape[0]
        # 4 枚を縦に並べているので 4 つに切って 1 枚ずつ読む（まとめて読むと取りこぼすことがある）
        texts = []
        for k in range(4):
            texts += decode_all(img[k * h // 4:(k + 1) * h // 4])
        results.append((f'{name} ({img.shape[1]}x{h})', 4, texts))

fail = 0
for name, want, texts in results:
    good = [t for t in texts if t == expected]
    bad = [t for t in texts if t != expected]
    ok = len(good) == want and not bad
    fail += not ok
    print(f"{'ok ' if ok else 'NG '} {name}: 読めた {len(good)}/{want}" + (f' 違う内容 {bad}' if bad else ''))
print('期待:', expected)
sys.exit(1 if fail else 0)
