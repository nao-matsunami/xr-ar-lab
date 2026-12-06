// e2e-check.mjs — 偽カメラで 認識 -> 登場 -> 台本 -> 見失い/再開 -> 終了ボタン まで通し、数値と画面を残す
//
//   node e2e-check.mjs <page-url> <fake-camera.y4m> <出力フォルダ>
//   例: node e2e-check.mjs http://127.0.0.1:8820/demos/meishi-ar/p/sample-mizuno/ /tmp/card.y4m /tmp/out
// スマホとして開く（isMobile・タッチあり）。パソコン扱いだとカメラなしの表示から始まるため
// 偽カメラは render-fake-camera.py で作る（1 秒後に名刺が映り、9〜11 秒は画面外）。
// 出力: shot-1-appear.png / shot-2-subtitle.png / shot-3-actions.png / e2e-result.json
import fs from 'node:fs'
import path from 'node:path'
import {chromium} from 'playwright-core'

const [url, y4m, outDir] = process.argv.slice(2)
fs.mkdirSync(outDir, {recursive: true})
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({
  executablePath: CHROME,
  args: ['--use-gl=angle', '--use-angle=metal', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    `--use-file-for-fake-video-capture=${y4m}`, '--autoplay-policy=no-user-gesture-required'],
})
// 記事用にスマホ幅で撮る
const ctx = await browser.newContext({viewport: {width: 390, height: 760}, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ['camera']})
const page = await ctx.newPage()
const logs = []
page.on('console', m => logs.push(`[${m.type()}] ${m.text()}`))
page.on('pageerror', e => logs.push(`[pageerror] ${e.message}`))
const requests = []
page.on('requestfinished', async (r) => {
  const res = await r.response()
  const sizes = await r.sizes().catch(() => null)
  requests.push({url: r.url(), status: res?.status(), type: res?.headers()['content-type'] || '', body: sizes?.responseBodySize ?? 0})
})

const t0 = Date.now()
// 記事用の画面を撮るので ?debug は付けない（fps などの数値は window.__meishi から読む）
await page.goto(url)
await page.waitForTimeout(1500)
await page.screenshot({path: path.join(outDir, 'shot-0-start.png')})
await page.click('#go')
const tClick = Date.now()

const waitLog = async (re, timeout) => {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const hit = logs.find(l => re.test(l))
    if (hit) { return hit }
    await page.waitForTimeout(100)
  }
  return null
}
const result = {url, startedAt: new Date(t0).toISOString()}
const found = await waitLog(/found after/, 30000)
result.found = found
if (found) {
  await page.waitForTimeout(450)
  await page.screenshot({path: path.join(outDir, 'shot-1-appear.png')})
  await page.waitForTimeout(2600)
  await page.screenshot({path: path.join(outDir, 'shot-2-subtitle.png')})
}
result.lost = await waitLog(/lost during/, 15000)
result.resumed = await waitLog(/resume from head/, 10000)
result.done = await waitLog(/script done/, 40000)
if (result.done) {
  await page.waitForTimeout(1200)
  await page.screenshot({path: path.join(outDir, 'shot-3-actions.png')})
}
result.state = await page.evaluate(() => {
  const a = window.__meishi.app
  return {fps: +a.fps.toFixed(1), state: a.state, foundSec: a.foundAt ? +((a.foundAt - a.t0) / 1000).toFixed(2) : null,
    loadedMB: +(window.__meishi.loadedBytes() / 1048576).toFixed(2),
    actionsVisible: !document.getElementById('actions').hidden, err: document.getElementById('err').hidden ? '' : document.getElementById('err').textContent}
})
result.elapsedSinceClickSec = (Date.now() - tClick) / 1000
result.requests = requests
result.requestBodyTotalMB = +(requests.reduce((s, r) => s + (r.body || 0), 0) / 1048576).toFixed(2)
result.external = requests.filter(r => !r.url.startsWith(new URL(url).origin) && !r.url.startsWith('data:') && !r.url.startsWith('blob:')).map(r => r.url)
result.logs = logs
fs.writeFileSync(path.join(outDir, 'e2e-result.json'), JSON.stringify(result, null, 2))
await browser.close()
const {logs: _l, requests: _r, ...summary} = result
console.log(JSON.stringify(summary, null, 2))
console.log(logs.filter(l => /meishi-ar|error|pageerror/i.test(l)).join('\n'))
