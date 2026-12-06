// make-card.mjs — 人ごとのフォルダ（p/<id>/）に、名刺 PNG（認識用・印刷用）・vCard・person.json を作る
//
// 使い方（make/ で npm install 済みのこと）:
//   node card/make-card.mjs ../p/<id>
// 入力: p/<id>/src/card.config.json（名刺の文言・色・QR の URL）と p/<id>/src/photo.jpg
// 出力（p/<id>/）:
//   card.png        認識ターゲット兼・画面表示用（長辺 1200px、91:55）。QR 入り
//   card-print.png  印刷用（91×55mm を 300dpi = 1075×650px、dpi メタデータ付き）
//   contact.vcf     「連絡先を保存」でダウンロードさせる vCard
//   person.json     ページ（app.js）が読む設定。名刺の寸法・表示名・ファイル名
// QR はローカルの qrcode ライブラリで作る（外部サービスは使わない）。誤り訂正 M・余白 4 セル。
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright-core'
import sharp from 'sharp'
import QRCode from 'qrcode'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const dir = path.resolve(process.argv[2] || path.join(HERE, '../../p/sample-mizuno'))
const id = path.basename(dir)
const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'src/card.config.json'), 'utf8'))
if (cfg.id !== id) { throw new Error(`card.config.json の id (${cfg.id}) がフォルダ名 (${id}) と違います`) }
if (!cfg.qrUrl.endsWith(`/p/${id}/`)) { throw new Error(`qrUrl が /p/${id}/ で終わっていません: ${cfg.qrUrl}`) }
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

// QR（SVG）。margin 4 = 周囲 4 セルの余白。版は URL の長さで決まる（約 50 字なら版 4・33 セル）
const qr = QRCode.create(cfg.qrUrl, {errorCorrectionLevel: 'M'})
const qrSvg = (await QRCode.toString(cfg.qrUrl, {type: 'svg', errorCorrectionLevel: 'M', margin: 4, color: {dark: '#000000', light: '#ffffff'}}))
  .replace(/<\?xml[^>]*>/, '').replace('<svg ', '<svg shape-rendering="crispEdges" ')

const esc = s => String(s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]))
let html = fs.readFileSync(path.join(HERE, 'card-template.html'), 'utf8')
html = html.replace(/\{\{(\w+)\}\}/g, (m, k) => {
  if (k === 'qrSvg') { return qrSvg }
  if (!(k in cfg)) { throw new Error(`card.config.json に ${k} がありません`) }
  return esc(cfg[k])
})
// 写真の相対パスを解決させるため、src/ に一時 HTML を置く
const tmp = path.join(dir, 'src', `.render-${id}.html`)
fs.writeFileSync(tmp, html)

const browser = await chromium.launch({executablePath: CHROME})
const shoot = async (longPx) => {
  const page = await browser.newPage({viewport: {width: 910, height: 550}, deviceScaleFactor: longPx / 910})
  await page.goto('file://' + tmp)
  await page.evaluate(() => document.fonts.ready)
  await page.waitForFunction(() => [...document.images].every(i => i.complete && i.naturalWidth > 0))
  // はみ出し検査（連絡先・氏名が QR や名刺の外に出ていないか）
  const overlap = await page.evaluate(() => {
    const r = s => document.querySelector(s).getBoundingClientRect()
    const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
    const qr = r('.qr')
    const out = []
    for (const s of ['.who', '.contact', '.logo', '.sample']) { if (hit(r(s), qr)) { out.push(`${s} が QR に重なる`) } }
    for (const s of ['.contact', '.name', '.qr']) { if (r(s).right > 910 - 10) { out.push(`${s} が右端からはみ出す`) } }
    const c = r('.contact')
    if (c.right > r('.sample').left && c.bottom > r('.sample').top) { out.push('連絡先が SAMPLE に重なる') }
    return out
  })
  if (overlap.length) { throw new Error('レイアウト: ' + overlap.join(' / ')) }
  const buf = await page.screenshot({clip: {x: 0, y: 0, width: 910, height: 550}})
  await page.close()
  return buf
}
const target = await shoot(1200)
const print = await shoot(1075)
await browser.close()
fs.unlinkSync(tmp)

await sharp(target).png().toFile(path.join(dir, 'card.png'))
await sharp(print).withMetadata({density: 300}).png().toFile(path.join(dir, 'card-print.png'))
const meta = await sharp(path.join(dir, 'card.png')).metadata()

// vCard 3.0（iOS / Android の連絡先アプリで読める形）
const vcf = [
  'BEGIN:VCARD', 'VERSION:3.0',
  `N:${cfg.familyName};${cfg.givenName};;;`,
  `FN:${cfg.familyName} ${cfg.givenName}`,
  `ORG:${cfg.shop}`,
  `TITLE:${cfg.title}`,
  `TEL;TYPE=WORK,VOICE:${cfg.tel}`,
  `ADR;TYPE=WORK:;;${cfg.address};;;${cfg.postal.replace('〒', '')};`,
  `URL:${cfg.url}`,
  ...(cfg.sample ? ['NOTE:SAMPLE（架空の見本データです）'] : []),
  'END:VCARD', '',
].join('\r\n')
fs.writeFileSync(path.join(dir, 'contact.vcf'), vcf)

// ページ（app.js）が読む設定。ファイル名はこのフォルダからの相対
const person = {
  _note: 'make/card/make-card.mjs が src/card.config.json から作る。手で直さない',
  id,
  name: `${cfg.familyName} ${cfg.givenName}`,
  title: cfg.title,
  shop: cfg.shop,
  sample: !!cfg.sample,
  card: {image: 'card.png', width: meta.width, height: meta.height, widthMeters: 0.091},
  model: 'chara.glb',
  script: 'script.json',
  vcard: 'contact.vcf',
  print: {a4Color: 'print-a4-color.pdf', a4Mono: 'print-a4-mono.pdf', l: 'print-l.jpg'},
  qr: {url: cfg.qrUrl, version: qr.version, modules: qr.modules.size, ecl: 'M'},
}
fs.writeFileSync(path.join(dir, 'person.json'), JSON.stringify(person, null, 2) + '\n')

for (const f of ['card.png', 'card-print.png', 'contact.vcf', 'person.json']) {
  const p = path.join(dir, f)
  const m = f.endsWith('.png') ? await sharp(p).metadata() : null
  console.log(f, fs.statSync(p).size, 'bytes', m ? `${m.width}x${m.height} density=${m.density}` : '')
}
console.log(`QR: 版 ${qr.version}・${qr.modules.size} セル・誤り訂正 M → ${cfg.qrUrl}`)
