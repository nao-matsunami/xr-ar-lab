// make-print.mjs — カラープリンターが無くても確かめられる印刷用データを作る
//
//   cd demos/meishi-ar/make && node print/make-print.mjs ../p/<id>
// 入力: p/<id>/card-print.png（91×55mm・300dpi）と card.png（card/make-card.mjs が作る）
// 出力（p/<id>/ に置く）:
//   card-mono.png        白黒版の名刺（認識の確認用。長辺 1200px）
//   print-a4-color.pdf   A4 に名刺を実寸で 4 枚・切り取り用の目印付き（カラー）
//   print-a4-mono.pdf    同じ配置の白黒版
//   print-l.jpg          L 判写真プリント用（89×127mm・300dpi = 1051×1500px）。名刺の長辺を L 判の長辺に沿わせて 1 枚
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright-core'
import sharp from 'sharp'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.resolve(process.argv[2] || path.join(HERE, '../../p/sample-mizuno'))
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const CARD = {w: 91, h: 55} // mm
const DPI = 300
const mm2px = mm => Math.round(mm / 25.4 * DPI)

const color = fs.readFileSync(path.join(OUT, 'card-print.png'))
const mono = await sharp(color).grayscale().png().toBuffer()
// 認識の確認に使う白黒版（card.png と同じ大きさ）
await sharp(path.join(OUT, 'card.png')).grayscale().png().toFile(path.join(OUT, 'card-mono.png'))

// ---- A4 PDF: 名刺を縦に 4 枚（周りに切り取り用の目印を置ける余白を取る） ----
const GAP = 12     // 名刺の間（mm）
const MARK_OFF = 2 // 目印と名刺の角の間（mm）
const MARK_LEN = 5 // 目印の長さ（mm）
const a4Html = (img, label) => {
  const left = (210 - CARD.w) / 2
  const top = (297 - (CARD.h * 4 + GAP * 3)) / 2
  const cards = []
  const marks = []
  for (let i = 0; i < 4; i++) {
    const y = top + i * (CARD.h + GAP)
    cards.push(`<img src="data:image/png;base64,${img.toString('base64')}" style="left:${left}mm;top:${y}mm">`)
    // 4 隅に L 字（角の延長線上。名刺には重ねない）
    for (const [cx, sx] of [[left, -1], [left + CARD.w, 1]]) {
      for (const [cy, sy] of [[y, -1], [y + CARD.h, 1]]) {
        // 横線は名刺の上下の辺の延長（横に切る位置）、縦線は左右の辺の延長（縦に切る位置）
        const hx = sx < 0 ? cx - MARK_OFF - MARK_LEN : cx + MARK_OFF
        marks.push(`<i style="left:${hx}mm;top:${cy}mm;width:${MARK_LEN}mm;height:0;border-top:0.2mm solid #000"></i>`)
        const vy = sy < 0 ? cy - MARK_OFF - MARK_LEN : cy + MARK_OFF
        marks.push(`<i style="left:${cx}mm;top:${vy}mm;width:0;height:${MARK_LEN}mm;border-left:0.2mm solid #000"></i>`)
      }
    }
  }
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><style>
    @page { size: A4; margin: 0 }
    html, body { margin: 0; width: 210mm; height: 297mm; position: relative; font-family: "Hiragino Sans", sans-serif; }
    img { position: absolute; width: ${CARD.w}mm; height: ${CARD.h}mm; }
    i { position: absolute; display: block; }
    .note { position: absolute; left: 10mm; right: 10mm; top: 5mm; font-size: 7pt; color: #444; line-height: 1.5; }
  </style></head><body>
  ${cards.join('\n')}
  ${marks.join('\n')}
  <div class="note">しゃべる名刺（試作・架空の見本）${label}／ 拡大・縮小なしで印刷してください（倍率 100%・「実際のサイズ」。「用紙に合わせる」は外す）。
  名刺 1 枚は 91×55mm。角の目印に沿って切り取ってください。</div>
  </body></html>`
}

const browser = await chromium.launch({executablePath: CHROME})
const page = await browser.newPage()
for (const [img, file, label] of [[color, 'print-a4-color.pdf', 'カラー版'], [mono, 'print-a4-mono.pdf', '白黒版']]) {
  await page.setContent(a4Html(img, label), {waitUntil: 'load'})
  await page.evaluate(() => document.fonts.ready)
  await page.pdf({path: path.join(OUT, file), format: 'A4', printBackground: true, preferCSSPageSize: true})
}
await browser.close()

// ---- L 判（89×127mm）: 名刺を 90 度回して中央に実寸で 1 枚 ----
const L = {w: mm2px(89), h: mm2px(127)}
const rotated = await sharp(color).rotate(90).resize(mm2px(CARD.h), mm2px(CARD.w)).toBuffer()
const noteSvg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${L.w}" height="120">
  <text x="${L.w / 2}" y="40" font-size="26" text-anchor="middle" fill="#666" font-family="Hiragino Sans">しゃべる名刺（試作・架空の見本）名刺 91×55mm</text>
  <text x="${L.w / 2}" y="80" font-size="26" text-anchor="middle" fill="#666" font-family="Hiragino Sans">L判（89×127mm）用。お店の設定で大きさが数％変わることがあります</text>
</svg>`)
await sharp({create: {width: L.w, height: L.h, channels: 3, background: '#ffffff'}})
  .composite([
    {input: rotated, left: Math.round((L.w - mm2px(CARD.h)) / 2), top: Math.round((L.h - mm2px(CARD.w)) / 2)},
    {input: noteSvg, left: 0, top: L.h - 150},
  ])
  .withMetadata({density: DPI})
  .jpeg({quality: 92})
  .toFile(path.join(OUT, 'print-l.jpg'))

for (const f of ['card-mono.png', 'print-a4-color.pdf', 'print-a4-mono.pdf', 'print-l.jpg']) {
  console.log(f, fs.statSync(path.join(OUT, f)).size)
}
