import { createHash } from 'node:crypto'
import { cp, lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'

const [edition, candidate, ...flags] = process.argv.slice(2)
const batch = flags.find((flag) => flag.startsWith('--batch='))?.slice('--batch='.length) || null
if (!edition || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(edition)) {
  throw new Error('用法：npm run publish-proof -- <印次编号> [交付根目录] [--batch=<批次编号>]')
}
const source = resolve('dist')
const destination = resolve(candidate || 'proof-releases', edition)
if (relative(source, destination) === '' || !relative(source, destination).startsWith('..')) {
  throw new Error('交付目录必须在构建目录之外')
}

async function files(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const found = []
  for (const entry of entries) {
    const absolute = join(directory, entry.name)
    if (entry.isDirectory()) found.push(...await files(absolute))
    else if (entry.isFile()) found.push(absolute)
    else throw new Error(`构建产物仅允许常规文件 ${entry.name}`)
  }
  return found.sort()
}

const items = await files(source)
const front = items.filter(path => !path.endsWith('.map'))
const maps = items.filter(path => path.endsWith('.map'))
if (!front.some(path => relative(source, path) === 'index.html')) throw new Error('构建缺少入口 index.html')
if (!maps.length) throw new Error('构建缺少内部调试资料，先用 INTERNAL_DEBUG=1 npm run build')
for (const path of front.filter(path => path.endsWith('.js'))) {
  const contents = await readFile(path, 'utf8')
  if (/\/[/#*][#@]?\s*sourceMappingURL\s*=/.test(contents)) {
    throw new Error(`公开脚本包含调试指向 ${basename(path)}`)
  }
}
const deployed = []
const privateMaps = []
await mkdir(dirname(destination), { recursive: true })
await mkdir(destination)
for (const [paths, directory, manifest] of [[front, 'public', deployed], [maps, 'private', privateMaps]]) {
  await mkdir(join(destination, directory))
  for (const path of paths) {
    const name = relative(source, path)
    const target = join(destination, directory, name)
    await mkdir(dirname(target), { recursive: true })
    await cp(path, target, { errorOnExist: true, force: false })
    const data = await readFile(target)
    manifest.push({ path: name, bytes: (await lstat(target)).size, sha256: createHash('sha256').update(data).digest('hex') })
  }
}
await writeFile(join(destination, 'private', 'receipt.json'), JSON.stringify({ edition, ...(batch ? { batch } : {}), deployed, maps: privateMaps }, null, 2) + '\n', { flag: 'wx' })
console.log(JSON.stringify({
  edition,
  batch,
  publicFiles: deployed.length,
  privateMaps: privateMaps.length,
  publicDirectory: join(destination, 'public'),
  next: 'npm run receive-batch -- <交付根目录>',
}))
