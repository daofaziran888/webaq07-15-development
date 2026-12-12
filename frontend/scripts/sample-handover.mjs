import { createHash } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

/**
 * 生成“交接样件”：同批两份印次交付。
 * EDITION-01：公开件与私有映射齐全，可独立领取。
 * EDITION-02：公开件可用、私有映射缺失，值班只能按公开件接收，缺图留维修补验。
 * 两个印次都含同名脚本 assets/app.js，但源码与映射不同，用来核对定位不会串到另一印次。
 */

const root = resolve(process.argv[2] || 'samples/handover-batch')
const batchLabel = 'SHIFT-1212'
const orderId = 'ORDER-2026-1212'

function digest(data) {
  return createHash('sha256').update(data).digest('hex')
}

function scriptFor(edition, question) {
  return [
    'const paper = document.querySelector("#paper");',
    'const heading = document.createElement("h1");',
    `heading.textContent = ${JSON.stringify(`考生校样 ${edition}`)};`,
    'paper.append(heading);',
    `const note = document.createElement("p");`,
    `note.textContent = ${JSON.stringify(question)};`,
    'paper.append(note);',
    '',
  ].join('\n')
}

function mappingFor(source, script) {
  const lines = script.split('\n').length
  const mappings = Array.from({ length: lines }, (_, index) => (index === 0 ? 'AAAA' : 'AACA')).join(';')
  return {
    version: 3,
    file: 'assets/app.js',
    sources: [source],
    sourcesContent: [script],
    names: [],
    mappings,
  }
}

async function write(file, contents, manifestPath = file) {
  const absolute = join(root, file)
  await mkdir(resolve(absolute, '..'), { recursive: true })
  await writeFile(absolute, contents)
  return {
    path: manifestPath,
    bytes: Buffer.byteLength(contents),
    sha256: digest(contents),
  }
}

async function edition(name, { complete, source, question }) {
  const publicDirectory = join(root, name, 'public')
  const privateDirectory = join(root, name, 'private')
  await mkdir(join(publicDirectory, 'assets'), { recursive: true })
  await mkdir(join(privateDirectory, 'assets'), { recursive: true })

  const script = scriptFor(name, question)
  const mapping = JSON.stringify(mappingFor(source, script), null, 2)
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>考生校样 ${name}</title></head>`
    + `<body><main id="paper"></main><script type="module" src="./assets/app.js"></script></body></html>\n`

  const deployed = [
    await write(join(name, 'public', 'index.html'), html, 'index.html'),
    await write(join(name, 'public', 'assets', 'app.js'), script, 'assets/app.js'),
  ]
  const maps = []
  if (complete) {
    maps.push(await write(join(name, 'private', 'assets', 'app.js.map'), mapping, 'assets/app.js.map'))
  }
  const receipt = {
    schema: 1,
    edition: name,
    batch: batchLabel,
    order: orderId,
    issuedAt: '2026-12-11T23:10:00.000Z',
    deployed,
    maps,
  }
  await writeFile(join(privateDirectory, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n')
}

await rm(root, { recursive: true, force: true })

await edition('EDITION-01', {
  complete: true,
  source: '../src/edition-one.ts',
  question: '第一份正式网页，程式引用回到首次领取印次。',
})

await edition('EDITION-02', {
  complete: false,
  source: '../src/edition-two.ts',
  question: '第二份网页，私有映射未随交付送达。',
})

await mkdir(join(root, 'vouchers'), { recursive: true })

await writeFile(join(root, 'vouchers', 'maintenance-FIRST.json'), JSON.stringify({
  id: 'VOUCHER-MAINTENANCE-1212',
  batchId: batchLabel,
  orderId,
  edition: 'EDITION-02',
  role: 'maintenance',
  holder: '维修组 周工',
  arrivedAt: '2026-12-11T23:42:00.000Z',
  note: 'EDITION-02 的私有映射仍缺，EDITION-01 资料已齐。',
}, null, 2) + '\n')

await writeFile(join(root, 'vouchers', 'print-AFTER-SHIFT.json'), JSON.stringify({
  id: 'VOUCHER-PRINT-1212',
  batchId: batchLabel,
  orderId,
  edition: 'EDITION-02',
  role: 'print',
  holder: '印务组 陈师傅',
  arrivedAt: '2026-12-12T00:20:00.000Z',
  publicDirectory: 'public',
  note: '首份网页已从正确公开目录取到，收件签据在换班后才送达。',
}, null, 2) + '\n')

console.log(JSON.stringify({
  batch: batchLabel,
  order: orderId,
  root,
  editions: ['EDITION-01', 'EDITION-02'],
  vouchers: ['vouchers/maintenance-FIRST.json', 'vouchers/print-AFTER-SHIFT.json'],
}))
