import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { resolveBatch } from './lib/proof-release.mjs'
import { listClaims, receiveBatch, summarizeReception } from './lib/receipts.mjs'

function parseArguments(argv) {
  const options = { inputs: [], json: false, quiet: false, strict: false }
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index]
    if (item === '--json') options.json = true
    else if (item === '--quiet') options.quiet = true
    else if (item === '--strict') options.strict = true
    else if (item === '--help' || item === '-h') options.help = true
    else if (item === '--batch-id' || item === '--batch') options.batchId = argv[++index]
    else if (item === '--root') options.root = argv[++index]
    else if (item === '--actor') options.actor = argv[++index]
    else if (item === '--no-write') options.write = false
    else if (item === '--report') options.report = argv[++index]
    else if (item.startsWith('--')) throw new Error(`未知参数：${item}`)
    else options.inputs.push(item)
  }
  return options
}

function formatLine(item) {
  const claim = item.claimable ? '可领公开件' : '不可领公开件'
  const locate = item.locatable ? '可定位私有源码' : '不可定位私有源码'
  const missing = item.missingMaps?.length ? `；缺图：${item.missingMaps.join('、')}` : ''
  return `${item.edition}  ${item.statusLabel}  ${item.materialLabel}  ${claim}；${locate}${missing}`
}

function help() {
  return [
    '用法：npm run receive-batch -- [印次目录|批次目录 ...] [选项]',
    '',
    '按印次逐条核对同批交付的公开件与私有映射，并留下值班交接回执。',
    '',
    '选项：',
    '  --batch <批次目录>   回执与领用记录写入该目录的 receipts/（默认取各印次的公共上级）',
    '  --batch-id <编号>    指定批次编号（同一编号再次接收会保留历史）',
    '  --actor <值班人>     记录值班接收人',
    '  --json               输出机器可读结果',
    '  --strict             只有全部印次完整接收时才返回成功',
    '  --no-write           只核对，不写入接收回执',
    '  --report <文件>      另存值班接收报告（供「值班接收」页面核对）',
    '  -h, --help           显示帮助',
    '',
    '示例：',
    '  npm run receive-batch -- proof-releases',
    '  npm run receive-batch -- proof-releases/EDITION-01 proof-releases/EDITION-02',
  ].join('\n')
}

async function main() {
  const options = parseArguments(process.argv.slice(2))
  if (options.help) {
    console.log(help())
    return 0
  }
  const batch = await resolveBatch(options.inputs, { batch: options.root })
  const received = await receiveBatch(batch, {
    root: options.root ?? batch.root,
    batchId: options.batchId,
    actor: options.actor,
    write: options.write,
  })
  const summary = summarizeReception(received.results)
  if (options.report) {
    const claims = await listClaims(received.root)
    await writeFile(resolve(options.report), JSON.stringify({
      kind: 'handover-report',
      version: 1,
      generatedAt: received.at,
      batch: {
        schema: received.schema,
        kind: received.kind,
        batchId: received.batchId,
        label: received.label,
        at: received.at,
        createdBy: received.createdBy,
        summary: received.summary,
        editions: received.editions,
        history: received.history,
      },
      claims,
    }, null, 2) + '\n')
  }
  if (options.json) {
    console.log(JSON.stringify({
      batchId: received.batchId,
      root: received.root,
      at: received.at,
      counts: summary.counts,
      accepted: summary.accepted,
      publicOnly: summary.publicOnly,
      rejected: summary.rejected,
      editions: received.editions,
      receipt: options.write === false ? null : `${received.root}/receipts/batch-${received.batchId}.json`,
    }, null, 2))
  } else if (!options.quiet) {
    console.log(`值班批量接收  batch=${received.batchId}  共 ${summary.counts.total} 个印次`)
    for (const item of received.editions) console.log(`  ${formatLine(item)}`)
    console.log(
      `接收结果：完整 ${summary.counts.accepted}，仅公开件 ${summary.counts.publicOnly}，未接收 ${summary.counts.rejected}；`
      + `可领公开件 ${summary.claimable.join('、') || '无'}；可定位私有源码 ${summary.locatable.join('、') || '无'}`,
    )
    if (options.write !== false) console.log(`接收回执：${received.root}/receipts/batch-${received.batchId}.json`)
  }
  if (options.strict) return summary.counts.accepted === summary.counts.total ? 0 : 1
  return summary.counts.rejected === summary.counts.total ? 1 : 0
}

main().then((code) => {
  process.exitCode = code
}).catch((error) => {
  console.error(`接收核对失败：${error.message}`)
  process.exitCode = 1
})
