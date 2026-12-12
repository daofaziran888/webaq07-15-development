import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { SourceMap } from 'node:module'
import { join, resolve } from 'node:path'

import { isReleaseDirectory, pathExists, readJson, releaseDirectories } from './lib/proof-release.mjs'

const argv = process.argv.slice(2)
const options = { edition: null, claimId: null, root: null }
const positional = []
for (let index = 0; index < argv.length; index += 1) {
  const item = argv[index]
  if (item === '--edition') options.edition = argv[++index]
  else if (item === '--claim') options.claimId = argv[++index]
  else if (item === '--root' || item === '--batch') options.root = argv[++index]
  else if (item === '--help' || item === '-h') options.help = true
  else if (item.startsWith('--')) throw new Error(`未知参数：${item}`)
  else positional.push(item)
}
const [releaseArgument, file, lineText, columnText] = positional
const line = Number(lineText)
const column = Number(columnText)

function help() {
  return [
    '用法：npm run locate-proof -- <印次目录|批次目录> <发布脚本相对路径> <行> <列> [选项]',
    '',
    '按签发回执核对脚本和私有调试资料，并定位到该印次自己的源码。',
    '',
    '选项：',
    '  --edition <印次>   批次目录下指定印次；两个印次都有同名脚本时必填',
    '  --claim <回执号>   按领用回执回到本次领取的印次（需配合 --root 批次目录）',
    '  --root <批次目录>  领用回执所在批次目录',
  ].join('\n')
}

if (options.help) {
  console.log(help())
  process.exitCode = 0
} else if (!releaseArgument || !file || !Number.isSafeInteger(line) || line < 1 || !Number.isSafeInteger(column) || column < 1) {
  throw new Error('用法：npm run locate-proof -- <印次目录> <发布脚本相对路径> <行> <列>')
} else {
  await locate()
}

async function locate() {
  let root = resolve(releaseArgument)

  if (options.claimId) {
    const batchRoot = resolve(options.root ?? releaseArgument)
    const claim = await readJson(join(batchRoot, 'receipts', `claim-${options.claimId}.json`))
    root = resolve(claim.directory)
    if (options.edition && claim.edition !== options.edition) {
      throw new Error(`回执 ${options.claimId} 属于印次 ${claim.edition}，不是 ${options.edition}`)
    }
    if (!claim.formalClaim && claim.status !== 'claimed') {
      throw new Error(`回执 ${options.claimId} 还是${claim.statusLabel}，未正式领取，不能按它定位源码`)
    }
  } else if (!await isReleaseDirectory(root)) {
    const editions = await releaseDirectories(root)
    if (!editions.length) throw new Error(`目录中没有印次交付：${root}`)
    const matches = options.edition
      ? editions.filter((directory) => directory.endsWith(`/${options.edition}`))
      : editions
    if (!matches.length) throw new Error(`目录中没有印次 ${options.edition}`)
    if (!options.edition && matches.length > 1) {
      throw new Error(`目录中有多个印次（${matches.map((directory) => directory.split('/').pop()).join('、')}），定位必须用 --edition 指定本次领取的印次`)
    }
    root = matches[0]
  }

  const receipt = JSON.parse(await readFile(join(root, 'private', 'receipt.json'), 'utf8'))
  if (file.includes('..') || !/^assets\/[A-Za-z0-9_.-]+\.js$/.test(file)) throw new Error('无效的发布脚本路径')
  if (receipt.edition && receipt.edition !== root.split('/').pop()) {
    throw new Error(`签发回执印次 ${receipt.edition} 与目录 ${root.split('/').pop()} 不符`)
  }
  if (options.edition && receipt.edition !== options.edition) {
    throw new Error(`签发回执属于印次 ${receipt.edition}，不是本次领取的 ${options.edition}`)
  }
  const deployed = receipt.deployed.find((entry) => entry.path === file)
  const mapping = receipt.maps.find((entry) => entry.path === `${file}.map`)
  if (!deployed || !mapping) throw new Error('这次签发没有该脚本或其调试资料')
  if (!await pathExists(join(root, 'private', mapping.path))) throw new Error('这次签发的私有调试资料缺失，定位不能借用其他印次的映射')
  const hash = (data) => createHash('sha256').update(data).digest('hex')
  const script = await readFile(join(root, 'public', deployed.path))
  const map = await readFile(join(root, 'private', mapping.path))
  if (hash(script) !== deployed.sha256 || hash(map) !== mapping.sha256) throw new Error('印制产物或私有调试资料与签发回执不符')
  const parsed = JSON.parse(map.toString('utf8'))
  if (parsed.file && parsed.file !== file && parsed.file !== file.split('/').pop()) {
    throw new Error('私有映射对应的脚本不是本次发布的脚本')
  }
  const located = new SourceMap(parsed).findEntry(line - 1, column - 1)
  if (!located.originalSource) throw new Error('这处位置没有对应源文件')
  console.log(JSON.stringify({
    edition: receipt.edition,
    directory: root,
    source: located.originalSource,
    line: located.originalLine + 1,
    column: located.originalColumn + 1,
  }))
}
