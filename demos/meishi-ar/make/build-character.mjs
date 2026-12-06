// build-character.mjs — 名刺ARキャラ用 GLB を1本にまとめる
//
// 元モデル: 2026-12-06 に Meshy Pro のプライベート設定で作り直したモデル（画像から生成 → 1 万面にリメッシュ →
//           自動リグ 66 関節 → 片手を振る（Wave_One_Hand）を追加して GLB で取得）。リポジトリの外に置く。
//           11 月の Free 生成モデル（CC BY 4.0）を使うときは MEISHI_SRC_GLB で character-motion-pack.glb を指定する
// 追加動作: Mixamo の既成モーション FBX（X Bot に当てて FBX Binary / With Skin / 30fps で取得）を
//           こちらの骨格へ移植する。方式は 11/05 の retarget-mixamo.mjs と同じ
//           （両骨格を T ポーズで比べ、ワールド回転の差分を移す。対応の無い補助骨は基準姿勢のまま）。
// 出力: ../p/sample-mizuno/chara.glb（MEISHI_OUT で変更。idle / wave / talk1 / talk2 / bow の5クリップ、テクスチャ 1K）
//
// 使い方: node build-character.mjs
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {Vector3, Quaternion, Matrix4, Texture, TextureLoader, AnimationMixer} from 'three'
import {FBXLoader} from 'three/examples/jsm/loaders/FBXLoader.js'
import {NodeIO} from '@gltf-transform/core'
import {ALL_EXTENSIONS} from '@gltf-transform/extensions'
import {prune, dedup, resample, textureCompress} from '@gltf-transform/functions'
import sharp from 'sharp'

const HERE = path.dirname(fileURLToPath(import.meta.url))
// MEISHI_SRC_GLB で差し替える（12/06 に Pro のプライベート設定で作り直したモデルはこちらで指定する）
const SRC_GLB = process.env.MEISHI_SRC_GLB || path.join(process.env.HOME,
  'ai-workspace/claude/projects/meishi-ar/meshy-pro/character-pro-rigged.glb')
// Mixamo の生 FBX はリポジトリに入れない（素材の再配布になるため）。ローカルの作業フォルダから読む
const MOTIONS = process.env.MEISHI_MOTIONS || path.join(process.env.HOME, 'ai-workspace/claude/projects/meishi-ar/motions')
const OUT = path.resolve(process.env.MEISHI_OUT || path.join(HERE, '../p/sample-mizuno/chara.glb'))
const FPS = 30

// 名前 -> FBX（loop はアプリ側で決めるので記録だけ）
const CLIPS = [
  {name: 'idle', file: 'idle_breathing.fbx', source: 'Mixamo Breathing Idle'},
  {name: 'talk1', file: 'talk1_general_conversation.fbx', source: 'Mixamo Talking (General Conversation)'},
  {name: 'talk2', file: 'talk2_question_one_hand.fbx', source: 'Mixamo Talking (Asking A Question With One Hand)'},
  {name: 'bow', file: 'bow_quick_formal.fbx', source: 'Mixamo Quick Formal Bow'},
]

// FBXLoader を Node で動かすための最小の下ごしらえ（テクスチャは読まない）
globalThis.window = {URL: globalThis.URL}
TextureLoader.prototype.load = function (u, cb) { const t = new Texture(); queueMicrotask(() => cb?.(t)); return t }

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
const doc = await io.read(SRC_GLB)
const root = doc.getRoot()
const skin = root.listSkins()[0]
const joints = skin.listJoints()
const ibmAcc = skin.getInverseBindMatrices()

// 親子関係とトポロジカル順（親が先）
const parentOf = new Map()
for (const n of root.listNodes()) for (const c of n.listChildren()) parentOf.set(c, n)
const jointSet = new Set(joints)
const hips = joints.find(n => n.getName() === 'mixamorig:Hips')
const order = []
;(function walk(n) { order.push(n); for (const c of n.listChildren()) if (jointSet.has(c)) walk(c) })(hips)
if (order.length !== joints.length) throw new Error(`joint walk ${order.length} != ${joints.length}`)

// 基準（バインド）姿勢。Armature とメッシュノードは単位行列（実測済み）なので bind world = IBM^-1
const bindWorld = new Map()
joints.forEach((n, k) => bindWorld.set(n, new Matrix4().fromArray(ibmAcc.getElement(k, new Array(16))).invert()))
const rest = new Map() // node -> {t,q,s} ローカル
for (const n of order) {
  const m = bindWorld.get(n).clone()
  const p = parentOf.get(n)
  if (jointSet.has(p)) m.premultiply(bindWorld.get(p).clone().invert())
  const t = new Vector3(), q = new Quaternion(), s = new Vector3()
  m.decompose(t, q, s)
  rest.set(n, {t, q, s})
}

// こちらの骨格の T ポーズ（腕を ±X に向け直す。11/05 と同じ補正）
const localTP = new Map([...rest].map(([n, r]) => [n, new Matrix4().compose(r.t, r.q, r.s)]))
let tp = new Map()
const updateTP = () => {
  tp = new Map()
  for (const n of order) {
    const p = parentOf.get(n)
    tp.set(n, jointSet.has(p) ? tp.get(p).clone().multiply(localTP.get(n)) : localTP.get(n).clone())
  }
}
updateTP()
const byName = s => joints.find(n => n.getName() === 'mixamorig:' + s)
for (const [side, sign] of [['Left', 1], ['Right', -1]]) {
  for (const [u, e] of [[side + 'Arm', side + 'ForeArm'], [side + 'ForeArm', side + 'Hand']]) {
    const i = byName(u), end = byName(e)
    const p = new Vector3(), q = new Quaternion(), sc = new Vector3()
    tp.get(i).decompose(p, q, sc)
    const dir = new Vector3().setFromMatrixPosition(tp.get(end)).sub(p).normalize()
    q.premultiply(new Quaternion().setFromUnitVectors(dir, new Vector3(sign, 0, 0)))
    const m = new Matrix4().compose(p, q, sc)
    const par = parentOf.get(i)
    if (jointSet.has(par)) m.premultiply(tp.get(par).clone().invert())
    localTP.set(i, m)
    updateTP()
  }
}
const targetTPQ = new Map([...tp].map(([n, m]) => { const q = new Quaternion(); m.decompose(new Vector3(), q, new Vector3()); return [n, q] }))
const targetHipY = new Vector3().setFromMatrixPosition(bindWorld.get(hips)).y

const report = {source: path.basename(SRC_GLB), fps: FPS, clips: []}

const retarget = (clipDef) => {
  const buf = fs.readFileSync(path.join(MOTIONS, clipDef.file))
  const src = new FBXLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '')
  let mesh
  src.traverse(o => { if (o.isSkinnedMesh && !mesh) { mesh = o } })
  src.updateMatrixWorld(true)
  const sb = new Map(mesh.skeleton.bones.map(b => [b.name, b]))
  const srcBind = new Map()
  mesh.skeleton.bones.forEach((b, k) => srcBind.set(b.name, mesh.skeleton.boneInverses[k].clone().invert()))
  const srcBindQ = new Map()
  for (const [name, m] of srcBind) { const q = new Quaternion(); m.decompose(new Vector3(), q, new Vector3()); srcBindQ.set(name, q) }
  const srcHipRest = new Vector3().setFromMatrixPosition(srcBind.get('mixamorigHips'))
  const scale = targetHipY / srcHipRest.y
  const clip = src.animations.find(c => c.tracks.length)
  const mixer = new AnimationMixer(src)
  mixer.clipAction(clip).play()
  const frames = Math.round(clip.duration * FPS) + 1
  const times = [], rot = new Map(order.map(n => [n, []])), hipT = []
  const unmatched = []
  for (let f = 0; f < frames; f++) {
    const time = Math.min(f / FPS, clip.duration)
    mixer.setTime(time)
    src.updateMatrixWorld(true)
    times.push(time)
    const worldQ = new Map()
    for (const n of order) {
      const name = n.getName().replace(':', '')
      const bone = sb.get(name)
      const par = parentOf.get(n)
      const pq = jointSet.has(par) ? worldQ.get(par) : new Quaternion()
      let local
      if (!bone) {
        if (f === 0) { unmatched.push(n.getName()) }
        local = rest.get(n).q.clone()
      } else {
        // ワールド回転 = 元の現在回転 * 元のバインド回転^-1 * こちらの T ポーズ回転
        const wq = bone.getWorldQuaternion(new Quaternion())
          .multiply(srcBindQ.get(name).clone().invert())
          .multiply(targetTPQ.get(n))
        local = pq.clone().invert().multiply(wq)
      }
      worldQ.set(n, pq.clone().multiply(local))
      rot.get(n).push(local)
      if (n === hips) {
        const p = bone.getWorldPosition(new Vector3())
        const d = p.sub(srcHipRest).multiplyScalar(scale)
        hipT.push(rest.get(n).t.clone().add(d))
      }
    }
  }
  // クォータニオンの符号をそろえる（補間で逆回りしないように）
  for (const arr of rot.values()) for (let k = 1; k < arr.length; k++) if (arr[k].dot(arr[k - 1]) < 0) arr[k].set(-arr[k].x, -arr[k].y, -arr[k].z, -arr[k].w)

  const anim = doc.createAnimation(clipDef.name)
  const buffer = root.listBuffers()[0]
  const input = doc.createAccessor().setType('SCALAR').setArray(new Float32Array(times)).setBuffer(buffer)
  const input2 = doc.createAccessor().setType('SCALAR').setArray(new Float32Array([0, times.at(-1)])).setBuffer(buffer)
  const add = (node, pathName, inp, arr, type) => {
    const out = doc.createAccessor().setType(type).setArray(new Float32Array(arr)).setBuffer(buffer)
    const sampler = doc.createAnimationSampler().setInput(inp).setOutput(out).setInterpolation('LINEAR')
    anim.addSampler(sampler)
    anim.addChannel(doc.createAnimationChannel().setTargetNode(node).setTargetPath(pathName).setSampler(sampler))
  }
  for (const n of order) {
    add(n, 'rotation', input, rot.get(n).flatMap(q => q.toArray()), 'VEC4')
    if (n === hips) {
      add(n, 'translation', input, hipT.flatMap(v => v.toArray()), 'VEC3')
    } else {
      const t = rest.get(n).t.toArray()
      add(n, 'translation', input2, [...t, ...t], 'VEC3')
    }
    const s = rest.get(n).s.toArray()
    add(n, 'scale', input2, [...s, ...s], 'VEC3')
  }
  report.clips.push({name: clipDef.name, source: clipDef.source, file: clipDef.file, duration: +clip.duration.toFixed(3), frames, scale: +scale.toFixed(6), unmatched})
  console.log(clipDef.name, clip.duration.toFixed(2) + 's', frames, 'frames, unmatched', unmatched.length)
}

// 既存クリップ: Wave_One_Hand だけ残して wave に改名
for (const a of root.listAnimations()) {
  if (a.getName() === 'Wave_One_Hand') { a.setName('wave') } else { a.dispose() }
}
for (const c of CLIPS) retarget(c)

// テクスチャ 1K（JPEG）。数センチの表示なので十分
await doc.transform(
  resample({tolerance: 1e-4}),
  dedup(),
  prune(),
  textureCompress({encoder: sharp, targetFormat: 'jpeg', resize: [1024, 1024], quality: 80}),
)

fs.mkdirSync(path.dirname(OUT), {recursive: true})
await io.write(OUT, doc)
const bytes = fs.statSync(OUT).size
const tri = root.listMeshes().reduce((s, m) => s + m.listPrimitives().reduce((t, p) => t + (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3, 0), 0)
report.output = {file: path.relative(path.join(HERE, '..'), OUT), bytes, triangles: tri, joints: joints.length,
  animations: root.listAnimations().map(a => a.getName()),
  textures: root.listTextures().map(t => ({mime: t.getMimeType(), size: t.getSize(), bytes: t.getImage().byteLength}))}
fs.writeFileSync(path.join(HERE, 'chara.report.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify(report.output, null, 2))
