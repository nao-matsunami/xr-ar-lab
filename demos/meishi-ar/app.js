// demos/meishi-ar/app.js — しゃべる名刺（試作）
//
// 名刺（card.png）を画像ターゲットとして認識し、名刺の右半分の上に 3D キャラ（assets/chara.glb）を立たせ、
// script.json の台本どおりに 音声＋字幕＋動作 で自己紹介させる。口パクは作らない（数センチで見えないため）。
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
// ?anydevice 互換のために残している（既定で PC のカメラも許可している）

import * as THREE_NS from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'

// XR8 の three.js レンダラは window.THREE を見る
window.THREE = {...THREE_NS}
const THREE = window.THREE

const PARAMS = new URLSearchParams(location.search)
const DEBUG = PARAMS.has('debug')
const LOG = '[meishi-ar]'

// card.png の実ピクセル寸法（make/card/make-card.mjs が 1200x725 で出す。91:55）
const W = 1200
const H = 725
const LONG = Math.max(W, H)
const SHORT = Math.min(W, H)
const CARD_WIDTH_M = 0.091
// キャラの高さ = 名刺の短辺 × 1.2、立つ位置 = 右半分の中央
const CHARA_HEIGHT = SHORT * 1.2
const CHARA_POS = {x: W / 4, y: -H * 0.08}
const POP_MS = 400
const FADE_S = 0.3
// 一度きりの動作（終わったら待機へ）。それ以外はループ
const ONCE = new Set(['wave', 'bow'])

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
  root: null, card: null, yaw: null, chara: null, shadow: null,
  mixer: null, actions: new Map(), current: null,
  visible: false, popStart: 0,
  // 台本の状態: idle（未開始）/ playing / done
  state: 'idle', line: 0, lineTimer: 0, lineToken: 0, audioDone: false, onceDone: false,
  fps: 0, frames: 0, fpsT: 0,
}

// --------------------------------------------------------------------------
// 素材の読み込み（ページを開いた時点で始める）
// --------------------------------------------------------------------------

const loadScript = fetch('script.json').then(r => {
  if (!r.ok) { throw new Error(`script.json ${r.status}`) }
  return r.json()
})

const loadChara = new GLTFLoader().loadAsync('assets/chara.glb')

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
  if (s.links?.reserve) { ui.reserve.href = s.links.reserve }
  if (s.links?.vcard) { ui.vcard.href = s.links.vcard }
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

  // yaw: 名刺の面の法線（+Z）まわりだけ回してカメラの方へ向ける
  app.yaw = new THREE.Group()
  app.yaw.position.set(CHARA_POS.x, CHARA_POS.y, 0)
  app.card.add(app.yaw)
  // stand: Y 上のモデルを名刺の面に垂直に立てる（X +90°。モデルの正面 +Z は名刺の -Y を向く）
  const stand = new THREE.Group()
  stand.rotation.x = Math.PI / 2
  app.yaw.add(stand)

  const gltf = await loadChara
  const model = gltf.scene
  const box = new THREE.Box3().setFromObject(model)
  const h = box.max.y - box.min.y
  const s = CHARA_HEIGHT / h
  model.scale.setScalar(s)
  model.position.y = -box.min.y * s
  model.traverse((o) => { if (o.isMesh) { o.frustumCulled = false } })
  stand.add(model)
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
      imagePath: 'card.png',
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

// カメラの方向（名刺の面に投影）へ左右だけ向ける
const tmpV = new THREE.Vector3()
const faceCamera = (dt) => {
  if (!app.yaw || !app.camera) { return }
  app.camera.getWorldPosition(tmpV)
  app.card.worldToLocal(tmpV)
  const dx = tmpV.x - CHARA_POS.x
  const dy = tmpV.y - CHARA_POS.y
  // モデル正面は yaw の -Y。atan2 の角度を -Y 基準にそろえる
  const target = Math.atan2(dy, dx) + Math.PI / 2
  let d = target - app.yaw.rotation.z
  d = Math.atan2(Math.sin(d), Math.cos(d))
  app.yaw.rotation.z += d * Math.min(1, dt * 8)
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
    if (status === 'failed') { showError('カメラを使えません。ブラウザの設定でカメラを許可してから開き直してください。') }
  },
  onException: (e) => {
    console.error(LOG, e)
    showError(`このブラウザでは動きませんでした（${e?.message || e}）。iPhone は Safari、Android は Chrome で開いてください。`)
  },
  onUpdate: () => {
    const now = performance.now()
    const dt = lastT ? Math.min(0.1, (now - lastT) / 1000) : 0
    lastT = now
    if (app.mixer && app.visible) { app.mixer.update(dt) }
    if (app.visible && app.yaw) {
      faceCamera(dt)
      const k = Math.min(1, (now - app.popStart) / POP_MS)
      const s = easeOutBack(k)
      app.yaw.scale.setScalar(Math.max(0.001, s))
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
    `${app.state} ${app.line + 1}`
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

ui.go.addEventListener('click', async () => {
  const why = unsupportedReason()
  if (why) { showError(why); return }
  ui.go.disabled = true
  unlockAudio()
  ui.start.hidden = true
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
    showError(`カメラを起動できませんでした（${e.message}）。`)
  }
})

ui.again.addEventListener('click', () => {
  ui.actions.hidden = true
  if (app.visible) {
    playLine(0)
  } else {
    app.state = 'idle'
    setHint('名刺にかざしてください')
  }
})

window.__meishi = {app, loadedBytes}
