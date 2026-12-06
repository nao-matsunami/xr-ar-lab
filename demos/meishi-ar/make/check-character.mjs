// check-character.mjs — chara.glb の各動作を固定時刻で撮って1枚の一覧にする（目視確認用）
// 使い方: node check-character.mjs <base-url-of-repo-root> <out.png>
//   例: node check-character.mjs http://127.0.0.1:8820 /tmp/sheet.png
import {chromium} from 'playwright-core'
import sharp from 'sharp'

const base = process.argv[2] || 'http://127.0.0.1:8820'
const out = process.argv[3] || 'character-sheet.png'
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({executablePath: CHROME, args: ['--use-gl=angle', '--use-angle=metal']})
const page = await browser.newPage({viewport: {width: 240, height: 320}})
const rows = [['wave', [0.5, 1.5, 2.5, 3.5]], ['idle', [0, 3, 6, 9]], ['talk1', [1, 3.5, 6, 9]], ['talk2', [0.5, 1.5, 2.5, 3.5]], ['bow', [0.3, 1.0, 1.5, 2.6]]]
const views = (process.env.VIEWS || 'front').split(',')
const tiles = []
let info
for (const view of views) {
  for (const [clip, ts] of rows) {
    for (const t of ts) {
      await page.goto(`${base}/demos/meishi-ar/make/preview.html?clip=${clip}&t=${t}&view=${view}`)
      await page.waitForFunction(() => window.__ready, null, {timeout: 20000})
      info ||= await page.evaluate(() => window.__info)
      tiles.push(await page.screenshot())
    }
  }
}
await browser.close()
const cols = 4, W = 240, H = 320
const composites = tiles.map((buf, i) => ({input: buf, left: (i % cols) * W, top: Math.floor(i / cols) * H}))
await sharp({create: {width: cols * W, height: Math.ceil(tiles.length / cols) * H, channels: 3, background: '#000'}}).composite(composites).png().toFile(out)
console.log(JSON.stringify(info), out)
