// make-card.mjs — 名刺 PNG（認識用・印刷用）と vCard を設定ファイルから作る
//
// 使い方（make/ で npm install 済みのこと）:
//   node card/make-card.mjs [card/card.config.json] [出力フォルダ=../..（demos/meishi-ar/）]
// 出力:
//   card.png        認識ターゲット兼・画面表示用（長辺 1200px、91:55）
//   card-print.png  印刷用（91×55mm を 300dpi = 1075×650px、dpi メタデータ付き）
//   contact.vcf     「連絡先を保存」でダウンロードさせる架空の vCard
import fs from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {chromium} from 'playwright-core'
import sharp from 'sharp'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const cfgPath = path.resolve(process.argv[2] || path.join(HERE, 'card.config.json'))
const outDir = path.resolve(process.argv[3] || path.join(HERE, '../..'))
const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

const esc = s => String(s).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]))
let html = fs.readFileSync(path.join(HERE, 'card-template.html'), 'utf8')
html = html.replace(/\{\{(\w+)\}\}/g, (m, k) => {
  if (!(k in cfg)) { throw new Error(`card.config.json に ${k} がありません`) }
  return esc(cfg[k])
})
// 写真の相対パスを解決させるため、設定ファイルと同じフォルダに一時 HTML を置く
const tmp = path.join(path.dirname(cfgPath), `.render-${cfg.id}.html`)
fs.writeFileSync(tmp, html)

const browser = await chromium.launch({executablePath: CHROME})
const shoot = async (longPx) => {
  const page = await browser.newPage({viewport: {width: 910, height: 550}, deviceScaleFactor: longPx / 910})
  await page.goto('file://' + tmp)
  await page.evaluate(() => document.fonts.ready)
  await page.waitForFunction(() => [...document.images].every(i => i.complete && i.naturalWidth > 0))
  const buf = await page.screenshot({clip: {x: 0, y: 0, width: 910, height: 550}})
  await page.close()
  return buf
}
const target = await shoot(1200)
const print = await shoot(1075)
await browser.close()
fs.unlinkSync(tmp)

await sharp(target).png().toFile(path.join(outDir, 'card.png'))
await sharp(print).withMetadata({density: 300}).png().toFile(path.join(outDir, 'card-print.png'))

// vCard 3.0（iOS / Android の連絡先アプリで読める形）。すべて架空
const vcf = [
  'BEGIN:VCARD', 'VERSION:3.0',
  `N:${cfg.familyName};${cfg.givenName};;;`,
  `FN:${cfg.familyName} ${cfg.givenName}`,
  `ORG:${cfg.shop}`,
  `TITLE:${cfg.title}`,
  `TEL;TYPE=WORK,VOICE:${cfg.tel}`,
  `ADR;TYPE=WORK:;;${cfg.address};;;${cfg.postal.replace('〒', '')};`,
  `URL:${cfg.url}`,
  'NOTE:SAMPLE（架空の見本データです）',
  'END:VCARD', '',
].join('\r\n')
fs.writeFileSync(path.join(outDir, 'contact.vcf'), vcf)

for (const f of ['card.png', 'card-print.png', 'contact.vcf']) {
  const p = path.join(outDir, f)
  const meta = f.endsWith('.png') ? await sharp(p).metadata() : null
  console.log(f, fs.statSync(p).size, 'bytes', meta ? `${meta.width}x${meta.height} density=${meta.density}` : '')
}
