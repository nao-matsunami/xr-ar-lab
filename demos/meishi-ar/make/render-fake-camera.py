#!/usr/bin/env python3
"""
名刺を机に置いてスマホをかざした風の偽カメラ映像を作る（Chrome の --use-file-for-fake-video-capture 用）。

  ~/.venvs/flowar/bin/python demos/meishi-ar/make/render-fake-camera.py demos/meishi-ar/card.png /tmp/card.y4m

640x480・20fps・30 秒（縦長 480x800 の偽カメラはヘッドレス Chrome で認識しなかったため横長。2026-12-06 実測）。名刺をはじめ 20 度、3〜5 秒で 42 度まで傾けて見下ろす（スマホを斜めに構えた想定）。タイムライン:
  0〜1 秒   名刺なし（認識待ちの表示を見る）
  1〜9 秒   名刺が映る（手ぶれ程度に揺れる）
  9〜11 秒  カメラを横へ振って名刺が画面の外へ（見失い -> 一時停止を見る）
  11〜30 秒 名刺が戻る（止めた行の頭から再開 -> 終了ボタンまで）
OpenCV と numpy が要る（~/.venvs/flowar に入っている）。

検証用の上書き（環境変数）:
  FAKE_SIZE=640x480     映像の大きさ
  FAKE_TILT=<度>        傾きを固定（0 = 真上・正面から）。見失いの区間も無くす
  FAKE_TILT_MAX=<度>    斜めにするときの傾き（既定 42）
  FAKE_ROLL=<度>        スマホを画面の中で回して持つ（画面の上方向が名刺の上からずれる）
  FAKE_SEC=<秒>         映像の長さ（既定 30）
  FAKE_BG=screen        机の代わりに黒っぽい背景（Mac の画面に表示した名刺を正面から写す想定）
"""
import math
import subprocess
import sys

import cv2
import numpy as np

card_path, out_path = sys.argv[1], sys.argv[2]
import os
# 検証用の上書き: FAKE_SIZE=640x480 / FAKE_TILT=<固定の傾き(度)>
W, H = (int(v) for v in os.environ.get('FAKE_SIZE', '640x480').split('x'))
FPS, SEC = 20, int(os.environ.get('FAKE_SEC', '30'))
card = cv2.imread(card_path)
ch, cw = card.shape[:2]
CARD_W = 91.0
CARD_H = CARD_W * ch / cw
rng = np.random.default_rng(3)
# 机の木目っぽい背景（認識の邪魔にならない程度のノイズ）
noise = cv2.resize(rng.random((H // 8, W // 8)).astype(np.float32), (W, H), interpolation=cv2.INTER_CUBIC)
desk = np.dstack([90 + 40 * noise, 110 + 40 * noise, 140 + 40 * noise]).astype(np.uint8)
desk = cv2.GaussianBlur(desk, (0, 0), 2)
if os.environ.get('FAKE_BG') == 'screen':
    desk = np.dstack([22 + 18 * noise] * 3).astype(np.uint8)
FIXED = os.environ.get('FAKE_TILT')
TILT_MAX = float(os.environ.get('FAKE_TILT_MAX', '42'))
ROLL = math.radians(float(os.environ.get('FAKE_ROLL', '0')))
# カメラの画角: 長辺 約 62 度
F = (max(W, H) / 2) / math.tan(math.radians(31))


def look_at(eye, target, up):
    z = target - eye
    z = z / np.linalg.norm(z)                 # カメラの前
    x = np.cross(z, up)
    x = x / np.linalg.norm(x)                 # 画面の右
    y = np.cross(z, x)                        # 画面の下
    return np.stack([x, y, z])


def project(Rm, eye, pts):
    c = (pts - eye) @ Rm.T
    return np.stack([F * c[:, 0] / c[:, 2] + W / 2, F * c[:, 1] / c[:, 2] + H / 2], 1)


ff = subprocess.Popen(['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'bgr24', '-s', f'{W}x{H}',
                       '-r', str(FPS), '-i', '-', '-pix_fmt', 'yuv420p', out_path], stdin=subprocess.PIPE)
# 名刺は z=0 の面（mm）、中心が原点、+Y が名刺の上。カメラは名刺の手前（-Y 側）から斜めに見下ろす
corners = np.array([[-CARD_W / 2, CARD_H / 2, 0], [CARD_W / 2, CARD_H / 2, 0],
                    [CARD_W / 2, -CARD_H / 2, 0], [-CARD_W / 2, -CARD_H / 2, 0]])
src = np.array([[0, 0], [cw, 0], [cw, ch], [0, ch]], np.float32)
for i in range(FPS * SEC):
    t = i / FPS
    frame = desk.copy()
    # 見失いの区間（9〜11 秒）はカメラを横へ振って名刺を画面の外へ出す
    pan = 0.0
    if FIXED:
        pass
    elif 8.5 <= t < 9:
        pan = (t - 8.5) / 0.5
    elif 9 <= t < 11:
        pan = 1.0
    elif 11 <= t < 11.5:
        pan = 1 - (t - 11) / 0.5
    if t >= 1:
        # 面の法線からの傾き。最初は浅め（20 度）で認識させ、3〜5 秒で斜め 42 度へ（スマホを構え直す想定）
        # 見失いから戻るときも浅い角度から入り、13〜15 秒で再び斜めへ
        ramp = lambda a, b: min(1.0, max(0.0, (t - a) / (b - a)))
        base = 20 + (TILT_MAX - 20) * (ramp(3, 5) - ramp(8, 8.5) + (ramp(13, 15) if t >= 11 else 0))
        if FIXED:
            base = float(FIXED)
        tilt = math.radians(base + 2 * math.sin(t * 0.7))
        yaw = math.radians(4 * math.sin(t * 0.45))
        dist = 165 + 8 * math.sin(t * 0.5)
        eye = np.array([dist * math.sin(tilt) * math.sin(yaw), -dist * math.sin(tilt) * math.cos(yaw), dist * math.cos(tilt)])
        # 横長の映像を縦画面で見ると左右が切れるので、キャラが立つ名刺の右半分を画面の中央に寄せる
        target = np.array([20 + 160 * pan + 2 * math.sin(t * 1.3), 16 + 2 * math.sin(t * 0.9), 32])
        # 上の目安は名刺の法線と名刺の上の間（真上から見ても向きが決まるように）
        Rm = look_at(eye, target, np.array([0, 1.0, 1.0]))
        if ROLL:
            # 光軸まわりに回す（画面の右・下の軸を回転）
            cr, sr = math.cos(ROLL), math.sin(ROLL)
            Rm = np.stack([cr * Rm[0] + sr * Rm[1], -sr * Rm[0] + cr * Rm[1], Rm[2]])
        dst = project(Rm, eye, corners).astype(np.float32)
        M = cv2.getPerspectiveTransform(src, dst)
        warped = cv2.warpPerspective(card, M, (W, H), flags=cv2.INTER_AREA)
        mask = cv2.warpPerspective(np.full((ch, cw), 255, np.uint8), M, (W, H))
        frame[mask > 0] = warped[mask > 0]
    frame = np.clip(frame.astype(np.int16) + rng.integers(-4, 5, frame.shape), 0, 255).astype(np.uint8)
    ff.stdin.write(frame.tobytes())
ff.stdin.close()
ff.wait()
print(out_path)
