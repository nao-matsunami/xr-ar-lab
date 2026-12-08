// check-intro.mjs — カメラなしの表示（パソコンで開いた／カメラを許可しなかった）を確かめて撮る
//
//   node check-intro.mjs <人物ページの URL> <出力フォルダ>
// 1. パソコン（マウス・カメラ不許可）として開く → 最初からカメラなしの表示になるか
// 2. スマホとして開き「開始」→ カメラを許可しない → 同じページでカメラなしの表示に切り替わるか
// どちらも 自己紹介の文章・「予約する」「連絡先を保存」が出て、音声ボタンがなく音声を取得しないことを検証する。
import fs from 'node:fs'
import path from 'node:path'
import {chromium} from 'playwright-core'

const [url, outDir] = process.argv.slice(2)
fs.mkdirSync(outDir, {recursive: true})
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const browser = await chromium.launch({executablePath: CHROME, args: ['--autoplay-policy=no-user-gesture-required']})
const result = {}

const inspect = async (page) => page.evaluate(async () => {
  const vis = id => { const e = document.getElementById(id); return !!e && !e.hidden && e.getBoundingClientRect().height > 0 }
  const lines = [...document.querySelectorAll('#introLines li')].map(li => li.textContent)
  return {
    intro: vis('intro'), start: vis('start'), note: document.getElementById('introNote')?.textContent || '',
    lines, listen: vis('listen'), reserve: document.getElementById('introReserve')?.href, reserveLabel: document.getElementById('introReserve')?.textContent, vcard: document.getElementById('introVcard')?.getAttribute('href'),
    cardLoaded: [...document.querySelectorAll('#intro img')].every(i => i.complete && i.naturalWidth > 0),
    hScroll: document.documentElement.scrollWidth > innerWidth,
    scrolls: (() => { scrollTo(0, 99999); const y = scrollY; scrollTo(0, 0); return y > 0 })(),
  }
})
// 1. パソコン
{
  const ctx = await browser.newContext({viewport: {width: 390, height: 760}, deviceScaleFactor: 2})
  const page = await ctx.newPage()
  const audioRequests = []
  page.on('request', r => { if (/\.m4a(?:$|\?)/i.test(r.url())) audioRequests.push(r.url()) })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.goto(url)
  await page.waitForTimeout(1500)
  result.pc = await inspect(page)
  await page.screenshot({path: path.join(outDir, 'intro-pc.png'), fullPage: true})
  result.pc.audioRequests = audioRequests
  result.pc.errors = errors
  await ctx.close()
}
// 2. スマホでカメラを許可しない
{
  const ctx = await browser.newContext({viewport: {width: 390, height: 760}, deviceScaleFactor: 2, isMobile: true, hasTouch: true})
  const page = await ctx.newPage()
  const audioRequests = []
  page.on('request', r => { if (/\.m4a(?:$|\?)/i.test(r.url())) audioRequests.push(r.url()) })
  const errors = []
  const logs = []
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => logs.push(m.text()))
  await page.goto(url)
  await page.waitForTimeout(1500)
  result.denied = {startShown: (await inspect(page)).start}
  await page.click('#go')
  await page.waitForTimeout(6000)
  Object.assign(result.denied, await inspect(page))
  await page.screenshot({path: path.join(outDir, 'intro-denied.png'), fullPage: true})
  result.denied.audioRequests = audioRequests
  result.denied.errors = errors
  result.denied.logs = logs.filter(l => /meishi-ar/.test(l))
  await ctx.close()
}
await browser.close()
fs.writeFileSync(path.join(outDir, 'intro-result.json'), JSON.stringify(result, null, 2))
console.log(JSON.stringify(result, null, 2))
for (const name of ['pc', 'denied']) {
  const r = result[name]
  if (!r.intro || r.lines.length !== 5 || r.listen || r.audioRequests.length || r.errors.length ||
      r.hScroll || !r.cardLoaded || r.reserve !== 'https://antymark.com/services/ar/' || r.reserveLabel !== 'ARサービスを見る' || r.vcard !== 'contact.vcf') {
    throw new Error(`Subtitle-only regression in ${name}`)
  }
}
if (!result.denied.startShown) throw new Error('Mobile start screen missing')
