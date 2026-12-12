import { resolve } from 'node:path'

import { resolveBatch } from './lib/proof-release.mjs'
import {
  claimPublic,
  continueClaim,
  inspectPrivate,
  listClaims,
  readClaim,
  readVoucher,
} from './lib/receipts.mjs'

function parseArguments(argv) {
  const options = { positional: [] }
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index]
    if (item === '--help' || item === '-h') options.help = true
    else if (item === '--json') options.json = true
    else if (item === '--edition') options.edition = argv[++index]
    else if (item === '--order') options.orderId = argv[++index]
    else if (item === '--voucher') options.voucherPath = argv[++index]
    else if (item === '--role') options.role = argv[++index]
    else if (item === '--mode') options.mode = argv[++index]
    else if (item === '--actor') options.actor = argv[++index]
    else if (item === '--claim') options.claimId = argv[++index]
    else if (item === '--root' || item === '--batch') options.root = argv[++index]
    else if (item === '--no-write') options.write = false
    else if (item.startsWith('--')) throw new Error(`未知参数：${item}`)
    else options.positional.push(item)
  }
  return options
}

function help() {
  return [
    '用法：node scripts/proof-claim.mjs <指令> [印次目录] [选项]',
    '',
    '指令：',
    '  claim       从原单领取公开件（--mode independent|preview）',
    '  continue    私有映射补齐后，从同一原单续办',
    '  inspect     维修角色单独查验私有映射（不凭公开领用资格）',
    '  list        查看原单下的领用回执',
    '',
    '选项：',
    '  --edition <印次>     领取哪个印次（缺省为批次内唯一印次）',
    '  --order <原单号>     必填；领用与续办都落在同一原单',
    '  --voucher <签据文件> 印务签据；维修签据不能用于公开领用',
    '  --role <print|maintenance>  无签据时声明角色（默认 print）',
    '  --claim <回执号>     续办或查验时指定已有领用回执',
    '  --root <批次目录>    回执目录（默认与印次同级的 receipts/）',
    '  --json               输出机器可读结果',
  ].join('\n')
}

async function main() {
  const [command, ...rest] = process.argv.slice(2)
  const options = parseArguments(rest)
  if (options.help || !command) {
    console.log(help())
    return 0
  }
  const voucher = options.voucherPath ? await readVoucher(options.voucherPath) : null
  const inputs = options.positional.length ? options.positional : (options.root ? [options.root] : [])
  if (!inputs.length) throw new Error('请提供批次目录或印次目录')
  const batch = await resolveBatch(inputs, { batch: options.root })

  if (command === 'list') {
    const claims = await listClaims(batch.root, { orderId: options.orderId })
    if (options.json) console.log(JSON.stringify(claims, null, 2))
    else if (!claims.length) console.log('该原单下暂无领用回执')
    else for (const claim of claims) {
      const prior = claim.priorMode ? `  先前：${claim.priorModeLabel}` : ''
      const current = claim.formalClaim ? '正式领取' : claim.statusLabel
      console.log(`${claim.edition}  ${current}  原单 ${claim.orderId}  ${claim.claimId}${prior}`)
    }
    return 0
  }

  if (command === 'claim') {
    const claim = await claimPublic(batch, { ...options, voucher, write: options.write })
    if (options.json) console.log(JSON.stringify(claim, null, 2))
    else {
      console.log(`${claim.edition}  ${claim.statusLabel}  原单 ${claim.orderId}`)
      console.log(claim.mode === 'preview'
        ? '这份公开件现按待验试阅挂起，不是正式领取；补齐私有映射后从原单续办首次正式领取。'
        : claim.missingMaps.length
          ? `这份公开件已由印务领用；缺图留维修补验：${claim.missingMaps.join('、')}`
          : '这份公开件已由印务领用，私有映射也已齐。')
      console.log(`领用回执：${claim.claimId}`)
    }
    return 0
  }

  if (command === 'continue') {
    if (!options.claimId) throw new Error('续办需要 --claim <回执号>，并回到同一原单')
    const { claim, action } = await continueClaim(batch, options.claimId, { ...options, voucher })
    if (options.json) console.log(JSON.stringify({ claim, action }, null, 2))
    else {
      console.log(`${claim.edition}  ${claim.statusLabel}  原单 ${claim.orderId}`)
      console.log(`本次办理：${action.actionLabel}；先前：${action.priorModeLabel}`)
      console.log(`领用回执：${claim.claimId}（已保留先前 ${action.priorMode} 记录）`)
    }
    return 0
  }

  if (command === 'inspect') {
    if (!options.edition) throw new Error('维修查验需要 --edition <印次>')
    const directory = batch.releases.find((item) => item.endsWith(`/${options.edition}`))
    if (!directory) throw new Error(`批次中没有印次 ${options.edition}`)
    const report = await inspectPrivate(directory, {
      root: batch.root,
      requireClaim: options.claimId,
      publicClaimed: options.claimId ? (await readClaim(batch.root, options.claimId)).status === 'claimed' : false,
    })
    if (options.json) console.log(JSON.stringify(report, null, 2))
    else {
      console.log(`${report.edition}  维修查验：${report.privateDiagnosable ? '私有映射可定位' : '私有映射不可定位'}`)
      if (report.missingMaps.length) console.log(`缺图：${report.missingMaps.join('、')}`)
      console.log(`公开件领用资格不由维修查验替代：${report.publicClaimed ? '该公开件已由印务正式领用' : '维修查验不改写公开领用状态'}`)
    }
    return 0
  }

  throw new Error(`未知指令：${command}`)
}

main().then((code) => {
  process.exitCode = code
}).catch((error) => {
  console.error(`办理失败：${error.message}`)
  process.exitCode = 1
})
