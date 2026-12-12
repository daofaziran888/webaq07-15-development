import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

import { isSafeRelativePath, pathExists, readJson, writeJsonAtomic } from './lib/proof-release.mjs'

/**
 * 补齐某个印次缺失的私有映射（维护端操作）。
 * 用法：node scripts/attach-map.mjs <印次目录> <公开脚本相对路径> <源码相对路径>
 *
 * 只补私有目录里的 .map，并同步签发回执；不改公开目录。
 */
const [releaseDirectory, scriptPath, sourcePath] = process.argv.slice(2)
if (!releaseDirectory || !scriptPath) {
  throw new Error('用法：node scripts/attach-map.mjs <印次目录> <公开脚本相对路径> <源码相对路径>')
}
if (!isSafeRelativePath(scriptPath) || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\.(mjs|cjs|js)$/.test(scriptPath)) {
  throw new Error('脚本路径必须是公开目录下的 assets/<脚本名>.js')
}
const source = sourcePath || `../src/${scriptPath.split('/').pop().replace(/\.js$/, '.ts')}`
const root = resolve(releaseDirectory)
const privateDirectory = join(root, 'private')
const receiptPath = join(privateDirectory, 'receipt.json')
if (!await pathExists(receiptPath)) throw new Error(`印次 ${root} 缺少私有签发回执`)
const receipt = await readJson(receiptPath)
const deployed = (receipt.deployed ?? []).find((entry) => entry.path === scriptPath)
if (!deployed) throw new Error(`签发回执没有公开脚本 ${scriptPath}`)
const publicPath = join(root, 'public', scriptPath)
if (!await pathExists(publicPath)) throw new Error(`公开脚本不存在：${scriptPath}`)
const data = await readFile(publicPath)
const digest = createHash('sha256').update(data).digest('hex')
if (digest !== deployed.sha256) throw new Error(`公开脚本与签发回执不符，不能补映射：${scriptPath}`)

const script = data.toString('utf8')
const lines = script.split('\n')
const mapping = {
  version: 3,
  file: scriptPath,
  sources: [source],
  sourcesContent: [script],
  names: [],
  mappings: lines.map((_, index) => (index === 0 ? 'AAAA' : 'AACA')).join(';'),
}
const mapPath = `${scriptPath}.map`
const target = join(privateDirectory, mapPath)
await mkdir(dirname(target), { recursive: true })
const encoded = JSON.stringify(mapping, null, 2) + '\n'
if (await pathExists(target)) throw new Error(`私有映射已存在：${mapPath}`)
await writeFile(target, encoded, { flag: 'wx' })
const entry = { path: mapPath, bytes: Buffer.byteLength(encoded), sha256: createHash('sha256').update(encoded).digest('hex') }
const maps = [...(receipt.maps ?? []).filter((item) => item.path !== mapPath), entry]
await writeJsonAtomic(receiptPath, { ...receipt, maps })
console.log(JSON.stringify({ edition: receipt.edition, map: mapPath, source }))
