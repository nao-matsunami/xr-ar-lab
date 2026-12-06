// check-pose.mjs — 偽カメラで認識させ、決まった時刻に画面と立ち方（見る角度・倒した角度）を残す
//
//   node check-pose.mjs <page-url> <fake-camera.y4m> <出力フォルダ> <名前> <認識からの秒,...>
//   例: node check-pose.mjs http://127.0.0.1:8820/demos/meishi-ar/ /tmp/top.y4m /tmp/out pose-top 3
// 出力: <名前>-<秒>.png と <名前>.json（各時刻の theta / lean / 足元 / 台本の状態、認識までの秒、ログ）
import fs from 'node:fs'
import path from 'node:path'
import {chromium} from 'playwright-core'

const [url, y4m, outDir, name, offsetsArg] = process.argv.slice(2)
const offsets = (offsetsArg || '3').split(',').map(Number)
fs.mkdirSync(outDir, {recursive: true})
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({
  executablePath: CHROME,
  args: ['--use-gl=angle', '--use-angle=metal', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
    `--use-file-for-fake-video-capture=${y4m}`, '--autoplay-policy=no-user-gesture-required'],
})
const ctx = await browser.newContext({viewport: {width: 390, height: 760}, deviceScaleFactor: 2, isMobile: true, hasTouch: true, permissions: ['camera']})
const page = await ctx.newPage()
const logs = []
page.on('console', m => logs.push(`[${m.type()}] ${m.text()}`))
page.on('pageerror', e => logs.push(`[pageerror] ${e.message}`))

await page.goto(url)
await page.waitForTimeout(1500)
await page.click('#go')
const tClick = Date.now()
let found = null
while (Date.now() - tClick < 30000) {
  found = logs.find(l => /found after/.test(l))
  if (found) { break }
  await page.waitForTimeout(100)
}
const tFound = Date.now()
const result = {url, y4m: path.basename(y4m), found, shots: []}
for (const sec of offsets) {
  const wait = tFound + sec * 1000 - Date.now()
  if (wait > 0) { await page.waitForTimeout(wait) }
  const file = `${name}-${sec}s.png`
  const pose = await page.evaluate(() => {
    const a = window.__meishi.app
    const p = a.pose
    return {visible: a.visible, theta: +p.theta.toFixed(1), lean: +p.lean.toFixed(1),
      up: p.up ? p.up.toArray().map(v => +v.toFixed(3)) : null,
      foot: p.foot ? [Math.round(p.foot.x), Math.round(p.foot.y)] : null,
      shadowOpacity: a.shadow ? +a.shadow.material.opacity.toFixed(2) : null,
      state: a.state, line: a.line + 1, fps: +a.fps.toFixed(1)}
  })
  await page.screenshot({path: path.join(outDir, file)})
  result.shots.push({sec, file, ...pose})
}
result.logs = logs
fs.writeFileSync(path.join(outDir, `${name}.json`), JSON.stringify(result, null, 2))
await browser.close()
const {logs: _l, ...summary} = result
console.log(JSON.stringify(summary, null, 2))
console.log(logs.filter(l => /error|pageerror/i.test(l)).join('\n'))
