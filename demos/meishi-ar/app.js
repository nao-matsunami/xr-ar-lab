// demos/meishi-ar/app.js — しゃべる名刺（全員で共有する本体）
//
// 人ごとのページ p/<id>/index.html から読み込まれる。人ごとの中身はそのフォルダの person.json に書いてある
// （名刺画像＝認識ターゲット、キャラ GLB、台本 script.json、vCard。make/card/make-card.mjs が作る）。
// 名刺を画像ターゲットとして認識し、名刺の右半分の上に 3D キャラを立たせ、
// 台本どおりに 音声＋字幕＋動作 で自己紹介させる。口パクは作らない（数センチで見えないため）。
//
// 入り方: 名刺の QR → このページ →「開始」1 回でカメラと音声の許可 → AR。途中に別のページや選択をはさまない。
// カメラが使えないとき（パソコンで開いた・許可しなかった・非対応の端末）は、同じ URL で
// 名刺画像・自己紹介の文章・音声の再生・「予約する」「連絡先を保存」を出す（QR を行き止まりにしない）。
//
// 立ち方: 名刺を斜めから見ているときは名刺に垂直に立つ。正面・真上に近い角度から見ているときは、
// 頭が画面の上を向くように見る人の側へ起こす（頭頂部だけが見える状態を避ける。updatePose / MIN_VIEW_DEG）。
// 端末の傾きセンサーは使わない（iPhone で許可の確認が増えるため）。
//
// エンジンは MIT 版（画像ターゲットのみ。SLAM は使わない）。構成は demos/flow-ar/core.js と同じ。
//
// 動き:
//   開始ボタン -> 音声の解禁（AudioContext.resume）-> XR8.run（ここでカメラ許可）
//   認識 -> キャラが 0.4 秒で拡大して登場 -> 台本を 1 行ずつ（音声が終わったら次。音声が無い行は文字数で時間を決める）
//   見失う -> 音声と動作を止めてキャラを隠す。再認識したら止めた行の頭から
//   台本の終了 -> 待機動作に戻り、「予約する」「連絡先を保存」「もう一度」
//
// ?debug     右上に fps・認識までの時間・読み込み量を出す
// ?ar        パソコンでも最初から AR の開始画面を出す（確認用）
// ?intro     スマホでもカメラなしの表示にする（確認用）

import * as THREE_NS from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'

// XR8 の three.js レンダラは window.THREE を見る
window.THREE = {...THREE_NS}
const THREE = window.THREE

const PARAMS = new URLSearchParams(location.search)
const DEBUG = PARAMS.has('debug')
const LOG = '[meishi-ar]'

// 人ごとの設定（このページと同じフォルダの person.json）
const PERSON = await fetch('person.json').then((r) => {
  if (!r.ok) { throw new Error(`person.json ${r.status}`) }
  return r.json()
}).catch((e) => {
  document.body.insertAdjacentHTML('beforeend', `<div id="err">ページの設定（person.json）を読めませんでした: ${e.message}</div>`)
  throw e
})

// 名刺画像の実ピクセル寸法（make-card.mjs が 1200x725 で出す。91:55）
const W = PERSON.card.width
const H = PERSON.card.height
const LONG = Math.max(W, H)
const SHORT = Math.min(W, H)
const CARD_WIDTH_M = PERSON.card.widthMeters
// キャラの高さ = 名刺の短辺 × 1.2、立つ位置 = 右半分の中央
const CHARA_HEIGHT = SHORT * 1.2
const CHARA_POS = {x: W / 4, y: -H * 0.08}
const POP_MS = 400
const FADE_S = 0.3
// 一度きりの動作（終わったら待機へ）。それ以外はループ
const ONCE = new Set(['wave', 'bow'])

// ---- 立ち方（調整用の定数はここにまとめる） ----
// キャラの上方向と「足元からカメラへの向き」のなす角の下限（度）。
// 名刺を斜めから見ているとき（法線とのなす角がこれ以上）は名刺に垂直に立つ。
// 正面・真上に近いときは、上方向を「画面の上方向を名刺の面に投影した向き」へ倒して、この角度を保つ
// （頭のてっぺんだけが見える状態を避ける）。
const MIN_VIEW_DEG = 45
// 上方向のならし（秒）。認識の揺れで震えないようにする
const UP_SMOOTH_S = 0.2
// 体の向き（上方向の軸まわり）のならしの速さ
const TURN_RATE = 8
// 倒れているときの足元: 名刺の右寄りの縦の線から、倒れる向きの逆（画面の下側）の縁へ寄せる。
// 顔写真（左）と氏名（中央）を体で隠しにくい位置
const LEAN_ANCHOR = {x: W * 0.38, y: 0}
const LEAN_EDGE_MARGIN = 40
// 影はこの角度まで倒れる間に薄くなって消える（度）
const SHADOW_FADE_DEG = 12

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]))
const SAMPLE_NOTE = PERSON.sample ? '<div class="sub">登場する人物・店舗・連絡先はすべて架空の見本です。</div>' : ''
const CREDIT = '<div class="sub credit">動作: Mixamo・Meshy</div>'
// 画面の部品（人ごとの index.html を薄く保つため、ここで組み立てる）
document.body.insertAdjacentHTML('afterbegin', `
  <canvas id="camerafeed"></canvas>
  <section id="start" hidden>
    <div class="who">${esc(PERSON.shop)}<br><b>${esc(PERSON.title)}　${esc(PERSON.name)}</b></div>
    <p>「開始」を押して、名刺にスマホをかざしてください。<br>名刺の上にキャラクターが現れて、字幕で自己紹介します。</p>
    <button id="go" type="button">開始</button>
    <img src="${esc(PERSON.card.image)}" alt="${esc(PERSON.name)} の名刺">
    <div class="sub">名刺が手元にないときは <a href="${esc(PERSON.card.image)}" target="_blank" rel="noopener">名刺画像を開く</a>（別の画面に表示してかざす）</div>
    <div class="sub"><a href="#" id="toIntro">カメラを使わずに見る</a></div>
    ${SAMPLE_NOTE}${CREDIT}
  </section>
  <section id="intro" hidden>
    <p class="note" id="introNote"></p>
    <img src="${esc(PERSON.card.image)}" alt="${esc(PERSON.name)} の名刺">
    <div class="who">${esc(PERSON.shop)}<br><b>${esc(PERSON.title)}　${esc(PERSON.name)}</b></div>
    <h2>自己紹介</h2>
    <ol id="introLines"></ol>
    <button id="listen" type="button" hidden>音声で聞く</button>
    <div class="links">
      <a id="introReserve" class="primary" hidden href="#" target="_blank" rel="noopener">予約する</a>
      <a id="introVcard" href="${esc(PERSON.vcard)}" download="contact.vcf">連絡先を保存</a>
    </div>
    <button id="tryAr" type="button" class="ghost" hidden>カメラで試す</button>
    ${SAMPLE_NOTE}${CREDIT}
  </section>
  <div id="hint" hidden></div>
  <div id="sub" hidden><span></span></div>
  <div id="actions" hidden>
    <a id="reserve" class="primary" hidden href="#" target="_blank" rel="noopener">予約する</a>
    <a id="vcard" href="${esc(PERSON.vcard)}" download="contact.vcf">連絡先を保存</a>
    <button id="again" type="button">もう一度</button>
  </div>
  <div id="err" hidden></div>
  <div id="hud" hidden></div>
`)

const $ = id => document.getElementById(id)
const ui = {
  start: $('start'), go: $('go'), hint: $('hint'), sub: $('sub'), subText: document.querySelector('#sub span'),
  actions: $('actions'), reserve: $('reserve'), vcard: $('vcard'), again: $('again'), err: $('err'), hud: $('hud'),
}
const setHint = (t) => { ui.hint.textContent = t || ''; ui.hint.hidden = !t }
const setSub = (t) => { ui.subText.textContent = t || ''; ui.sub.hidden = !t }
const showError = (t) => {
  console.warn(LOG, 'error:', t)
  ui.err.textContent = t
  ui.err.hidden = false
  setHint('')
}

const app = {
  t0: 0,
  foundAt: 0,
  script: null,
  audio: {ctx: null, buffers: new Map(), source: null},
  scene: null, camera: null,
  root: null, card: null, pivot: null, chara: null, shadow: null,
  // 立ち方: up = キャラの上方向（名刺の座標）、foot = 足元、lean = 法線から倒した角度（度）、theta = 見る角度（度）
  pose: {up: null, dir: null, foot: null, lean: 0, theta: 0, snap: true},
  mixer: null, actions: new Map(), current: null,
  visible: false, popStart: 0,
  // 台本の状態: idle（未開始）/ playing / done
  state: 'idle', line: 0, lineTimer: 0, lineToken: 0, audioDone: false, onceDone: false,
  fps: 0, frames: 0, fpsT: 0,
}

// --------------------------------------------------------------------------
// 素材の読み込み（ページを開いた時点で始める）
// --------------------------------------------------------------------------

const loadScript = fetch(PERSON.script, {cache: 'no-cache'}).then(r => {
  if (!r.ok) { throw new Error(`script.json ${r.status}`) }
  return r.json()
})

const loadChara = new GLTFLoader().loadAsync(PERSON.model)

// 音声はバイト列だけ先に取り、AudioContext ができてから decode する
const loadAudioBytes = loadScript.then(s => Promise.all(s.lines.filter(l => l.audio).map(async (l) => {
  try {
    const r = await fetch(l.audio)
    if (!r.ok) { throw new Error(r.status) }
    return [l.audio, await r.arrayBuffer()]
  } catch (e) {
    console.warn(LOG, 'audio fetch failed', l.audio, e)
    return [l.audio, null]
  }
})))

loadScript.then((s) => {
  app.script = s
  $('listen').hidden = !s.lines.some(l => l.audio)
  if (s.links?.reserve) {
    for (const button of [ui.reserve, $('introReserve')]) {
      button.href = s.links.reserve
      if (s.links.reserveLabel) { button.textContent = s.links.reserveLabel }
      button.hidden = false
    }
  }
  if (s.links?.vcard) { ui.vcard.href = s.links.vcard; $('introVcard').href = s.links.vcard }
  $('introLines').innerHTML = s.lines.map(l => `<li>${esc(l.text)}</li>`).join('')
}).catch((e) => showError(`台本（script.json）を読めませんでした: ${e.message}`))

// --------------------------------------------------------------------------
// 音声（Web Audio。開始ボタンの操作内で resume して iOS の制限を解く）
// --------------------------------------------------------------------------

const unlockAudio = () => {
  const AC = window.AudioContext || window.webkitAudioContext
  if (!AC) { return }
  const ctx = new AC()
  // 無音を 1 サンプル鳴らして解禁（iOS は操作内での再生が必要）
  const b = ctx.createBuffer(1, 1, 22050)
  const s = ctx.createBufferSource()
  s.buffer = b
  s.connect(ctx.destination)
  s.start(0)
  ctx.resume?.()
  app.audio.ctx = ctx
  loadAudioBytes.then(list => Promise.all(list.map(async ([key, bytes]) => {
    if (!bytes) { return }
    try {
      const buf = await new Promise((res, rej) => ctx.decodeAudioData(bytes, res, rej))
      app.audio.buffers.set(key, buf)
    } catch (e) {
      console.warn(LOG, 'audio decode failed', key, e)
    }
  }))).then(() => console.log(LOG, `audio ready: ${app.audio.buffers.size} files`))
}

const stopAudio = () => {
  const s = app.audio.source
  app.audio.source = null
  if (s) {
    s.onended = null
    try { s.stop() } catch (e) { /* 再生前 */ }
  }
}

// --------------------------------------------------------------------------
// 動作
// --------------------------------------------------------------------------

const setMotion = (name) => {
  const next = app.actions.get(name) || app.actions.get('idle')
  if (!next) { return }
  const prev = app.current
  if (prev === next && !ONCE.has(name)) { return }
  next.reset()
  next.setLoop(ONCE.has(name) ? THREE.LoopOnce : THREE.LoopRepeat, Infinity)
  next.clampWhenFinished = ONCE.has(name)
  next.setEffectiveTimeScale(1)
  next.setEffectiveWeight(1)
  next.play()
  if (prev && prev !== next) {
    prev.crossFadeTo(next, FADE_S, false)
  }
  app.current = next
  app.onceDone = !ONCE.has(name)
}

const onMotionFinished = (e) => {
  if (e.action !== app.current) { return }
  app.onceDone = true
  // 一度きりの動作が音声より先に終わったら待機へ
  setMotion('idle')
  maybeFinishLine()
}

// --------------------------------------------------------------------------
// 台本
// --------------------------------------------------------------------------

const textDuration = t => Math.max(1.6, 0.8 + t.length * 0.13)

const playLine = (i) => {
  const lines = app.script?.lines || []
  if (i >= lines.length) { finishScript(); return }
  const token = ++app.lineToken
  app.state = 'playing'
  app.line = i
  app.audioDone = false
  clearTimeout(app.lineTimer)
  stopAudio()
  const l = lines[i]
  console.log(LOG, `line ${i + 1}/${lines.length}: ${l.motion} "${l.text}"`)
  setSub(l.text)
  setMotion(l.motion || 'idle')
  const buf = l.audio && app.audio.buffers.get(l.audio)
  const ctx = app.audio.ctx
  if (buf && ctx) {
    const s = ctx.createBufferSource()
    s.buffer = buf
    s.connect(ctx.destination)
    s.onended = () => { if (token === app.lineToken) { app.audioDone = true; maybeFinishLine() } }
    app.audio.source = s
    s.start(0)
  } else {
    if (l.audio) { console.warn(LOG, `no audio for line ${i + 1}; using text length`) }
    app.lineTimer = setTimeout(() => {
      if (token === app.lineToken) { app.audioDone = true; maybeFinishLine() }
    }, textDuration(l.text) * 1000)
  }
}

// 次の行へは音声の終わりで進む。最後の行だけは一度きりの動作（お辞儀）の終わりも待つ
const maybeFinishLine = () => {
  if (app.state !== 'playing' || !app.audioDone) { return }
  const last = app.line >= app.script.lines.length - 1
  if (last && !app.onceDone) { return }
  playLine(app.line + 1)
}

const finishScript = () => {
  app.state = 'done'
  stopAudio()
  setSub('')
  setMotion(app.script?.after?.motion || 'idle')
  ui.actions.hidden = false
  console.log(LOG, 'script done')
}

const pauseScript = () => {
  app.lineToken++
  clearTimeout(app.lineTimer)
  stopAudio()
  setSub('')
  if (app.mixer) { app.mixer.timeScale = 0 }
}

const resumeScript = () => {
  if (app.mixer) { app.mixer.timeScale = 1 }
  if (app.state === 'playing') {
    console.log(LOG, `resume from head of line ${app.line + 1}`)
    playLine(app.line)
  } else if (app.state === 'idle') {
    playLine(0)
  }
}

// --------------------------------------------------------------------------
// シーン
// --------------------------------------------------------------------------

// 足元の薄い丸い影（放射グラデーションのテクスチャ）
const makeShadow = () => {
  const c = document.createElement('canvas')
  c.width = c.height = 128
  const g = c.getContext('2d')
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64)
  grd.addColorStop(0, 'rgba(0,0,0,0.55)')
  grd.addColorStop(0.55, 'rgba(0,0,0,0.25)')
  grd.addColorStop(1, 'rgba(0,0,0,0)')
  g.fillStyle = grd
  g.fillRect(0, 0, 128, 128)
  const tex = new THREE.CanvasTexture(c)
  const size = CHARA_HEIGHT * 0.42
  const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size * 0.8),
    new THREE.MeshBasicMaterial({map: tex, transparent: true, depthWrite: false}))
  m.position.set(CHARA_POS.x, CHARA_POS.y, 1)
  m.material.opacity = 1
  return m
}

const buildScene = async () => {
  const {scene} = app
  scene.add(new THREE.HemisphereLight(0xffffff, 0x445566, 2.2))
  const dir = new THREE.DirectionalLight(0xffffff, 1.6)
  dir.position.set(1, 3, 2)
  scene.add(dir)

  // root = 名刺の姿勢（エンジンの値）。card = 横長の名刺の向きに合わせた板（flow-ar と同じ扱い）。
  // card の中は名刺のピクセル単位: +X が名刺の右、+Y が上、+Z が名刺の面から手前
  app.root = new THREE.Group()
  app.root.visible = false
  app.card = new THREE.Group()
  app.root.add(app.card)
  scene.add(app.root)

  if (DEBUG) {
    const frame = new THREE.Mesh(new THREE.PlaneGeometry(W, H),
      new THREE.MeshBasicMaterial({color: 0x00ffcc, wireframe: true}))
    app.card.add(frame)
  }

  app.shadow = makeShadow()
  app.card.add(app.shadow)

  // pivot: 足元。姿勢は updatePose が毎フレーム決める（モデルの +Y = 上方向、+Z = 正面 = カメラ側）
  app.pivot = new THREE.Group()
  app.pivot.position.set(CHARA_POS.x, CHARA_POS.y, 0)
  app.card.add(app.pivot)
  app.pose.up = new THREE.Vector3(0, 0, 1)
  app.pose.dir = new THREE.Vector2(0, 1)
  app.pose.foot = new THREE.Vector2(CHARA_POS.x, CHARA_POS.y)

  const gltf = await loadChara
  const model = gltf.scene
  const box = new THREE.Box3().setFromObject(model)
  const h = box.max.y - box.min.y
  const s = CHARA_HEIGHT / h
  model.scale.setScalar(s)
  model.position.y = -box.min.y * s
  model.traverse((o) => { if (o.isMesh) { o.frustumCulled = false } })
  app.pivot.add(model)
  app.chara = model

  app.mixer = new THREE.AnimationMixer(model)
  for (const clip of gltf.animations) { app.actions.set(clip.name, app.mixer.clipAction(clip)) }
  app.mixer.addEventListener('finished', onMotionFinished)
  setMotion('idle')
  console.log(LOG, `chara loaded: clips=${[...app.actions.keys()].join(',')} height=${h.toFixed(2)}`)
}

// --------------------------------------------------------------------------
// ターゲット
// --------------------------------------------------------------------------

const configureTargets = () => {
  XR8.XrController.configure({
    disableWorldTracking: true,
    imageTargetData: [{
      imagePath: PERSON.card.image,
      name: 'meishi',
      type: 'PLANAR',
      metadata: {},
      moveable: true,
      physicalWidthInMeters: CARD_WIDTH_M,
      properties: {
        left: 0, top: 0, width: W, height: H, originalWidth: W, originalHeight: H,
        isRotated: false, inputMode: 'BASIC', unit: 'mm', physicalWidthInMeters: CARD_WIDTH_M,
      },
    }],
  })
}

// detail.scale はターゲット長辺のワールド長。横長画像はエンジン内で 90° 回して読まれるので
// 横長の板を Z 回りに -90° 回して合わせる（flow-ar / showcase と同じ実測）
const onImage = ({detail}, found) => {
  if (detail.name !== 'meishi' || !app.root) { return }
  const sw = detail.scaledWidth || 1
  const sh = detail.scaledHeight || 1
  app.root.position.copy(detail.position)
  app.root.quaternion.copy(detail.rotation)
  app.root.scale.setScalar((detail.scale || 1) / LONG)
  app.card.rotation.z = sw > sh ? -Math.PI / 2 : 0
  if (!app.visible) {
    app.visible = true
    app.root.visible = true
    app.popStart = performance.now()
    app.pose.snap = true
    setHint('')
    if (!app.foundAt) {
      app.foundAt = performance.now()
      console.log(LOG, `found after ${((app.foundAt - app.t0) / 1000).toFixed(2)}s (scale=${(detail.scale || 0).toFixed(4)})`)
    } else {
      console.log(LOG, 'refound')
    }
    resumeScript()
  }
}

const onImageLost = ({detail}) => {
  if (detail.name !== 'meishi' || !app.visible) { return }
  app.visible = false
  app.root.visible = false
  pauseScript()
  setHint('名刺にかざしてください')
  console.log(LOG, `lost during ${app.state} line ${app.line + 1}`)
}

// 立ち方を決める（名刺の座標で計算する。+Z = 名刺の面の法線 = カメラ側）
//   v = 足元からカメラへの向き、theta = 法線と v のなす角
//   theta >= MIN_VIEW_DEG なら上方向は法線のまま（名刺の上に立つ）
//   それより浅いときは、上方向を法線から「画面の上を名刺の面に投影した向き」へ、v とのなす角が MIN_VIEW_DEG になるまで倒す
//   体の向きは、上方向の軸まわりでカメラ側へ回す（これまでと同じ）
const N = new THREE.Vector3(0, 0, 1)
const tmp = {cam: new THREE.Vector3(), v: new THREE.Vector3(), su: new THREE.Vector3(), up: new THREE.Vector3(),
  f: new THREE.Vector3(), x: new THREE.Vector3(), q: new THREE.Quaternion(), cq: new THREE.Quaternion(), m: new THREE.Matrix4()}
const MIN_VIEW = THREE.MathUtils.degToRad(MIN_VIEW_DEG)

// 足元から向き d の逆へ進んで、名刺の縁（内側に余白）に当たる点
const leanFoot = (d) => {
  const hx = W / 2 - LEAN_EDGE_MARGIN
  const hy = H / 2 - LEAN_EDGE_MARGIN
  const dx = -d.x
  const dy = -d.y
  let t = Infinity
  if (Math.abs(dx) > 1e-6) { t = Math.min(t, ((dx > 0 ? hx : -hx) - LEAN_ANCHOR.x) / dx) }
  if (Math.abs(dy) > 1e-6) { t = Math.min(t, ((dy > 0 ? hy : -hy) - LEAN_ANCHOR.y) / dy) }
  if (!isFinite(t) || t < 0) { t = 0 }
  return {x: LEAN_ANCHOR.x + dx * t, y: LEAN_ANCHOR.y + dy * t}
}

const updatePose = (dt) => {
  if (!app.pivot || !app.camera) { return }
  const P = app.pose
  // カメラの位置と画面の上方向を名刺の座標へ
  app.camera.getWorldPosition(tmp.cam)
  app.card.worldToLocal(tmp.cam)
  app.camera.getWorldQuaternion(tmp.q)
  app.card.getWorldQuaternion(tmp.cq)
  tmp.su.set(0, 1, 0).applyQuaternion(tmp.q).applyQuaternion(tmp.cq.invert())
  tmp.su.z = 0
  if (tmp.su.lengthSq() < 1e-6) { tmp.su.set(0, 1, 0) }
  tmp.su.normalize()

  tmp.v.set(tmp.cam.x - P.foot.x, tmp.cam.y - P.foot.y, tmp.cam.z).normalize()
  const cosT = tmp.v.z
  P.theta = THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(cosT, -1, 1)))
  // up(a) = N cos a + su sin a。v との内積 = R cos(a - phi)。これが cos(MIN_VIEW) 以下になる最小の a
  const s = tmp.su.dot(tmp.v)
  const R = Math.hypot(cosT, s)
  const c = Math.cos(MIN_VIEW)
  let a = 0
  if (R > c) { a = Math.atan2(s, cosT) + Math.acos(c / R) }
  a = THREE.MathUtils.clamp(a, 0, Math.PI / 2)
  tmp.up.copy(N).multiplyScalar(Math.cos(a)).addScaledVector(tmp.su, Math.sin(a))

  // 上方向のならし（指数平滑。認識直後は即座に合わせる）
  if (P.snap) { P.up.copy(tmp.up) } else { P.up.lerp(tmp.up, 1 - Math.exp(-dt / UP_SMOOTH_S)).normalize() }
  P.lean = THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(P.up.z, -1, 1)))
  if (Math.hypot(P.up.x, P.up.y) > 1e-4) { P.dir.set(P.up.x, P.up.y).normalize() }

  // 足元: 立っているときは CHARA_POS、倒れるほど画面の下側の縁へ
  const k = Math.min(1, P.lean / MIN_VIEW_DEG)
  const e = leanFoot(P.dir)
  P.foot.set(CHARA_POS.x + (e.x - CHARA_POS.x) * k, CHARA_POS.y + (e.y - CHARA_POS.y) * k)
  app.pivot.position.set(P.foot.x, P.foot.y, 0)
  app.shadow.position.set(P.foot.x, P.foot.y, 1)
  app.shadow.material.opacity = THREE.MathUtils.clamp(1 - P.lean / SHADOW_FADE_DEG, 0, 1)
  app.shadow.visible = app.shadow.material.opacity > 0.01

  // 体の向き: カメラへの向きを上方向に垂直な面へ投影して正面（+Z）にする
  tmp.v.set(tmp.cam.x - P.foot.x, tmp.cam.y - P.foot.y, tmp.cam.z).normalize()
  tmp.f.copy(tmp.v).addScaledVector(P.up, -tmp.v.dot(P.up))
  if (tmp.f.lengthSq() < 1e-6) { P.snap = false; return }
  tmp.f.normalize()
  tmp.x.crossVectors(P.up, tmp.f)
  tmp.m.makeBasis(tmp.x, P.up, tmp.f)
  tmp.q.setFromRotationMatrix(tmp.m)
  if (P.snap) { app.pivot.quaternion.copy(tmp.q) } else { app.pivot.quaternion.slerp(tmp.q, 1 - Math.exp(-dt * TURN_RATE)) }
  P.snap = false
}

const easeOutBack = (t) => { const c = 1.4; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2) }

// --------------------------------------------------------------------------
// パイプライン
// --------------------------------------------------------------------------

let lastT = 0
const pipelineModule = () => ({
  name: 'meishi-ar',
  onStart: ({canvas}) => {
    const {scene, camera} = XR8.Threejs.xrScene()
    app.scene = scene
    app.camera = camera
    canvas.addEventListener('touchmove', e => e.preventDefault(), {passive: false})
    XR8.XrController.updateCameraProjectionMatrix({origin: camera.position, facing: camera.quaternion})
    buildScene().catch(e => showError(`キャラクターを読み込めませんでした: ${e.message}`))
    setHint('名刺にかざしてください')
  },
  onCameraStatusChange: ({status}) => {
    console.log(LOG, 'camera', status)
    if (status === 'failed') { cameraFailed('カメラを使えなかったので、自己紹介の内容をここに表示しています。名刺の上で見るには、ブラウザの設定でカメラを許可してから開き直してください。') }
  },
  onException: (e) => {
    console.error(LOG, e)
    cameraFailed(`このブラウザでは名刺の上に表示できなかったので（${e?.message || e}）、自己紹介の内容をここに表示しています。iPhone は Safari、Android は Chrome で開くと名刺の上で見られます。`)
  },
  onUpdate: () => {
    const now = performance.now()
    const dt = lastT ? Math.min(0.1, (now - lastT) / 1000) : 0
    lastT = now
    if (app.mixer && app.visible) { app.mixer.update(dt) }
    if (app.visible && app.pivot) {
      updatePose(dt)
      const k = Math.min(1, (now - app.popStart) / POP_MS)
      const s = easeOutBack(k)
      app.pivot.scale.setScalar(Math.max(0.001, s))
      app.shadow.scale.setScalar(Math.max(0.001, k))
    }
    // fps（1 秒ごと）
    app.frames++
    if (now - app.fpsT >= 1000) {
      app.fps = app.frames * 1000 / (now - app.fpsT)
      app.frames = 0
      app.fpsT = now
      if (DEBUG) { updateHud() }
    }
  },
  listeners: [
    {event: 'reality.imagefound', process: e => onImage(e, true)},
    {event: 'reality.imageupdated', process: e => onImage(e, false)},
    {event: 'reality.imagelost', process: onImageLost},
  ],
})

const loadedBytes = () => performance.getEntriesByType('resource')
  .concat(performance.getEntriesByType('navigation'))
  .reduce((s, r) => s + (r.transferSize || r.encodedBodySize || 0), 0)

const updateHud = () => {
  ui.hud.hidden = false
  ui.hud.textContent = `fps ${app.fps.toFixed(1)}\n` +
    `found ${app.foundAt ? ((app.foundAt - app.t0) / 1000).toFixed(2) + 's' : '-'}\n` +
    `load ${(loadedBytes() / 1048576).toFixed(2)}MB\n` +
    `${app.state} ${app.line + 1}\n` +
    `view ${app.pose.theta.toFixed(0)}° lean ${app.pose.lean.toFixed(0)}°`
}

// --------------------------------------------------------------------------
// 開始
// --------------------------------------------------------------------------

const unsupportedReason = () => {
  if (!window.isSecureContext) { return 'HTTPS で開いてください（カメラは安全な接続でしか使えません）。' }
  if (!navigator.mediaDevices?.getUserMedia) { return 'このブラウザはカメラに対応していません。iPhone は Safari、Android は Chrome で開いてください。' }
  const c = document.createElement('canvas')
  if (!(c.getContext('webgl2') || c.getContext('webgl'))) { return 'このブラウザは 3D 表示（WebGL）に対応していません。' }
  return ''
}

const waitXR = () => new Promise((res) => {
  if (window.XR8) { res(); return }
  window.addEventListener('xrloaded', () => res(), {once: true})
})

// スマホ・タブレットらしいか（パソコンで開いたときはカメラなしの表示から始める）
const isPhoneLike = () => matchMedia('(pointer: coarse)').matches ||
  /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
  (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) // iPadOS は Mac を名乗る

// ---- カメラなしの表示 ----
const intro = {audio: null, index: -1}
const stopIntroAudio = () => {
  if (intro.audio) { intro.audio.onended = null; intro.audio.pause(); intro.audio = null }
  intro.index = -1
  $('listen').textContent = '音声で聞く'
  for (const li of $('introLines').children) { li.classList.remove('now') }
}
const playIntroLine = (i) => {
  const lines = app.script?.lines || []
  for (const [k, li] of [...$('introLines').children].entries()) { li.classList.toggle('now', k === i) }
  if (i >= lines.length) { stopIntroAudio(); return }
  intro.index = i
  const l = lines[i]
  if (!l.audio) { setTimeout(() => { if (intro.index === i) { playIntroLine(i + 1) } }, textDuration(l.text) * 1000); return }
  const a = new Audio(l.audio)
  intro.audio = a
  a.onended = () => { if (intro.audio === a) { playIntroLine(i + 1) } }
  a.play().catch((e) => { console.warn(LOG, 'intro audio failed', e); stopIntroAudio() })
}
$('listen').addEventListener('click', () => {
  if (intro.index >= 0) { stopIntroAudio(); return }
  $('listen').textContent = '止める'
  playIntroLine(0)
})

const showIntro = (note, allowAr) => {
  ui.start.hidden = true
  $('introNote').textContent = note || ''
  $('introNote').hidden = !note
  $('tryAr').hidden = !allowAr
  $('intro').hidden = false
  document.documentElement.classList.add('scroll')
  console.log(LOG, `intro shown: ${note}`)
}

// AR の途中でカメラが使えないと分かったとき: 止めて、同じページでカメラなしの表示へ
const cameraFailed = (note) => {
  console.warn(LOG, 'camera failed:', note)
  try { window.XR8?.stop() } catch (e) { /* 起動前 */ }
  pauseScript()
  app.visible = false
  ui.actions.hidden = true
  setHint('')
  $('camerafeed').hidden = true
  showIntro(note, false)
}

const startAR = async () => {
  const why = unsupportedReason()
  if (why) { showIntro(why + ' 自己紹介の内容をここに表示しています。', false); return }
  stopIntroAudio()
  ui.go.disabled = true
  $('tryAr').disabled = true
  if (app.script?.lines.some(l => l.audio)) { unlockAudio() }
  ui.start.hidden = true
  $('intro').hidden = true
  document.documentElement.classList.remove('scroll')
  await waitXR()
  configureTargets()
  XR8.addCameraPipelineModules([
    XR8.GlTextureRenderer.pipelineModule(),
    XR8.Threejs.pipelineModule(),
    XR8.XrController.pipelineModule(),
    XRExtras.FullWindowCanvas.pipelineModule(),
    pipelineModule(),
  ])
  app.t0 = performance.now()
  try {
    XR8.run({canvas: $('camerafeed'), allowedDevices: XR8.XrConfig.device().ANY})
  } catch (e) {
    cameraFailed(`カメラを起動できなかったので（${e.message}）、自己紹介の内容をここに表示しています。`)
  }
}

ui.go.addEventListener('click', startAR)
$('tryAr').addEventListener('click', startAR)
$('toIntro').addEventListener('click', (e) => { e.preventDefault(); showIntro('', true) })

// 最初の表示を決める
{
  const why = unsupportedReason()
  if (why) {
    showIntro(why + ' 自己紹介の内容をここに表示しています。', false)
  } else if (PARAMS.has('intro') || (!isPhoneLike() && !PARAMS.has('ar'))) {
    showIntro(PARAMS.has('intro') ? '' : 'パソコンで開いたので、自己紹介の内容をここに表示しています。スマホで名刺の QR を読むと、名刺の上にキャラクターが現れて字幕で自己紹介します。', true)
    $('tryAr').textContent = 'この端末のカメラで試す'
  } else {
    ui.start.hidden = false
  }
}

ui.again.addEventListener('click', () => {
  ui.actions.hidden = true
  if (app.visible) {
    playLine(0)
  } else {
    app.state = 'idle'
    setHint('名刺にかざしてください')
  }
})

window.__meishi = {app, loadedBytes, person: PERSON}
