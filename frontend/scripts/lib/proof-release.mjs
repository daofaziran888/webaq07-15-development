import { createHash } from 'node:crypto'
import { lstat, readdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

const SCRIPT_EXTENSIONS = ['.js', '.mjs', '.cjs']
const TEXT_EXTENSIONS = ['.js', '.mjs', '.cjs', '.css', '.html', '.htm', '.json', '.svg', '.txt', '.xml']
const DEBUG_REFERENCE = /sourceMappingURL\s*=\s*([^\s'"*]+)/g

export async function pathExists(path) {
  try {
    await lstat(path)
    return true
  } catch {
    return false
  }
}

export async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'))
}

export async function sha256File(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

export async function writeJsonAtomic(path, value) {
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`
  await writeFile(temporary, JSON.stringify(value, null, 2) + '\n')
  const { rename } = await import('node:fs/promises')
  await rename(temporary, path)
}

export function isSafeRelativePath(path) {
  if (typeof path !== 'string' || path.length === 0) return false
  if (path.includes('\0') || path.includes('\\')) return false
  if (path.startsWith('/') || /^[a-zA-Z]:/.test(path)) return false
  const parts = path.split('/')
  return parts.every((part) => part !== '' && part !== '.' && part !== '..')
}

export async function isReleaseDirectory(path) {
  const publicExists = await pathExists(join(path, 'public'))
  const privateExists = await pathExists(join(path, 'private'))
  return publicExists || privateExists
}

export async function releaseDirectories(root) {
  if (!await pathExists(root)) return []
  const entries = await readdir(root, { withFileTypes: true })
  const found = []
  const internal = new Set(['node_modules', 'receipts', 'claims', 'vouchers'])
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (entry.name.startsWith('.') || internal.has(entry.name)) continue
    const absolute = join(root, entry.name)
    if (await isReleaseDirectory(absolute)) found.push(absolute)
  }
  return found.sort((left, right) => left.localeCompare(right))
}

/** 列出目录下的常规文件，返回相对路径（统一使用 /）。 */
export async function walkFiles(root) {
  const files = []
  const links = []
  const unreadable = []

  async function visit(directory, prefix) {
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      unreadable.push({ path: prefix || '.', message: error.message })
      return
    }
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      const absolute = join(directory, entry.name)
      const name = prefix ? `${prefix}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        await visit(absolute, name)
      } else if (entry.isFile()) {
        files.push({ path: name, absolute })
      } else if (entry.isSymbolicLink()) {
        links.push(name)
      } else {
        unreadable.push({ path: name, message: '不是常规文件' })
      }
    }
  }

  if (await pathExists(root)) await visit(root, '')
  files.sort((left, right) => left.path.localeCompare(right.path))
  return { files, links, unreadable }
}

function extension(path) {
  const index = path.lastIndexOf('.')
  return index < 0 ? '' : path.slice(index).toLowerCase()
}

function issue(list, code, message, extra = {}) {
  list.push({ code, message, ...extra })
}

function inside(root, path) {
  const child = resolve(root, path)
  const value = relative(resolve(root), child)
  return value !== '' && !value.startsWith('..') && !value.startsWith(`..${sep}`) && !value.startsWith(sep)
}

function expectedMapPath(path) {
  return `${path}.map`
}

async function inspectMap(root, entry, issues, warnings) {
  const relativePath = entry.path
  if (!isSafeRelativePath(relativePath)) {
    issue(issues, 'unsafe-map-path', `私有映射路径不安全：${relativePath}`)
    return false
  }
  const absolute = join(root, relativePath)
  if (!inside(root, relativePath)) {
    issue(issues, 'unsafe-map-path', `私有映射越出交付目录：${relativePath}`)
    return false
  }
  if (!await pathExists(absolute)) {
    issue(issues, 'missing-private-map', `缺少私有映射：${relativePath}`)
    return false
  }
  const stats = await lstat(absolute)
  if (!stats.isFile()) {
    issue(issues, 'invalid-private-map', `私有映射不是常规文件：${relativePath}`)
    return false
  }
  const data = await readFile(absolute)
  if (typeof entry.sha256 === 'string') {
    const digest = createHash('sha256').update(data).digest('hex')
    if (digest !== entry.sha256) {
      issue(issues, 'private-map-hash-mismatch', `私有映射与回执不符：${relativePath}`)
      return false
    }
  }
  if (typeof entry.bytes === 'number' && entry.bytes !== stats.size) {
    issue(issues, 'private-map-size-mismatch', `私有映射大小与回执不符：${relativePath}`)
    return false
  }
  let mapping
  try {
    mapping = JSON.parse(data.toString('utf8'))
  } catch {
    issue(issues, 'invalid-private-map', `私有映射不是有效 JSON：${relativePath}`)
    return false
  }
  if (mapping.version !== 3 || !Array.isArray(mapping.sources) || typeof mapping.mappings !== 'string') {
    issue(issues, 'invalid-private-map', `私有映射格式不完整：${relativePath}`)
    return false
  }
  if (mapping.sources.some((source) => typeof source !== 'string' || source.length === 0)) {
    issue(issues, 'invalid-private-map', `私有映射的源文件列表无效：${relativePath}`)
    return false
  }
  return true
}

async function inspectPublic(root, issues, warnings) {
  const result = {
    exists: false,
    files: [],
    indexPresent: false,
    safe: true,
    references: [],
    missing: [],
  }
  if (!await pathExists(root)) {
    issue(issues, 'missing-public-directory', '缺少公开目录 public')
    result.safe = false
    return result
  }
  result.exists = true
  const walked = await walkFiles(root)
  if (walked.unreadable.length) {
    for (const item of walked.unreadable) issue(issues, 'unreadable-public-file', `公开文件不可读取：${item.path}`)
    result.safe = false
  }
  if (walked.links.length) {
    for (const path of walked.links) issue(issues, 'public-symlink', `公开包不允许符号链接：${path}`)
    result.safe = false
  }
  result.indexPresent = walked.files.some((file) => file.path === 'index.html')
  if (!result.indexPresent) {
    issue(issues, 'missing-public-entry', '公开包缺少入口 index.html')
    result.safe = false
  }
  if (await pathExists(join(root, 'private'))) {
    issue(issues, 'public-private-directory', '公开包内出现了 private 目录')
    result.safe = false
  }
  for (const file of walked.files) {
    result.files.push(file.path)
    const suffix = extension(file.path)
    if (suffix === '.map') {
      issue(issues, 'public-map-leak', `公开包不应包含映射文件：${file.path}`, { file: file.path })
      result.safe = false
      continue
    }
    if (file.path.split('/').includes('private')) {
      issue(issues, 'public-private-path', `公开包路径指向私有资料：${file.path}`, { file: file.path })
      result.safe = false
    }
    if (!TEXT_EXTENSIONS.includes(suffix)) continue
    let text
    try {
      text = await readFile(file.absolute, 'utf8')
    } catch {
      issue(issues, 'unreadable-public-file', `公开文件不可读取：${file.path}`)
      result.safe = false
      continue
    }
    for (const match of text.matchAll(DEBUG_REFERENCE)) {
      const target = match[1]
      result.references.push({ file: file.path, target })
      issue(issues, 'public-debug-reference', `公开文件含调试引用：${file.path} -> ${target}`, { file: file.path })
      result.safe = false
      if (target.includes('.map') || target.includes('private')) {
        issue(issues, 'debug-reference-to-private-map', `公开文件的调试引用指向私有映射：${file.path} -> ${target}`, { file: file.path })
      }
    }
  }
  return result
}

/**
 * 按签发回执核对一份印次交付。
 * 只检查，不修改交付目录，也不依赖任何领取状态。
 */
export async function verifyRelease(directory, options = {}) {
  const root = resolve(directory)
  const edition = options.edition || basename(root)
  const issues = []
  const warnings = []
  const missingMaps = []
  const verifiedMaps = []
  const deployed = []
  const maps = []
  const publicDirectory = join(root, 'public')
  const privateDirectory = join(root, 'private')
  const receiptPath = join(privateDirectory, 'receipt.json')

  const publicState = await inspectPublic(publicDirectory, issues, warnings)
  let receipt = null
  let receiptDigest = null
  if (!await pathExists(privateDirectory)) {
    issue(issues, 'missing-private-directory', '缺少私有目录 private，无法核对调试资料')
  } else if (!await pathExists(receiptPath)) {
    issue(issues, 'missing-private-receipt', '缺少私有签发回执 private/receipt.json')
  } else {
    try {
      receipt = await readJson(receiptPath)
      receiptDigest = await sha256File(receiptPath)
    } catch (error) {
      issue(issues, 'invalid-private-receipt', `私有签发回执无法读取：${error.message}`)
    }
  }

  let receiptEditionMatches = false
  if (receipt) {
    if (typeof receipt.edition !== 'string' || !receipt.edition) {
      issue(issues, 'invalid-receipt-edition', '签发回执缺少印次编号')
    } else if (receipt.edition !== edition) {
      issue(issues, 'edition-mismatch', `签发回执印次 ${receipt.edition} 与交付目录 ${edition} 不符`)
    } else {
      receiptEditionMatches = true
    }
    if (!Array.isArray(receipt.deployed) || receipt.deployed.length === 0) {
      issue(issues, 'invalid-receipt-deployed', '签发回执没有公开文件清单')
    } else {
      deployed.push(...receipt.deployed)
    }
    if (!Array.isArray(receipt.maps)) {
      issue(issues, 'invalid-receipt-maps', '签发回执没有私有映射清单')
    } else {
      maps.push(...receipt.maps)
    }
  }

  const deployedPaths = new Set()
  const publicPaths = new Set(publicState.files)
  for (const entry of deployed) {
    const path = entry?.path
    if (!isSafeRelativePath(path)) {
      issue(issues, 'unsafe-public-path', `签发回执中的公开文件路径不安全：${String(path)}`)
      continue
    }
    if (path.endsWith('.map')) {
      issue(issues, 'map-in-public-manifest', `签发回执把映射列入了公开文件：${path}`)
      continue
    }
    if (deployedPaths.has(path)) {
      issue(issues, 'duplicate-public-path', `签发回执重复列出公开文件：${path}`)
      continue
    }
    deployedPaths.add(path)
    const absolute = join(publicDirectory, path)
    if (!inside(publicDirectory, path) || !await pathExists(absolute)) {
      issue(issues, 'missing-public-file', `缺少公开文件：${path}`, { file: path })
      publicState.missing.push(path)
      continue
    }
    const stats = await lstat(absolute)
    if (!stats.isFile()) {
      issue(issues, 'invalid-public-file', `公开文件不是常规文件：${path}`, { file: path })
      continue
    }
    const data = await readFile(absolute)
    if (typeof entry.sha256 === 'string') {
      const digest = createHash('sha256').update(data).digest('hex')
      if (digest !== entry.sha256) {
        issue(issues, 'public-hash-mismatch', `公开文件与签发回执不符：${path}`, { file: path })
      }
    }
    if (typeof entry.bytes === 'number' && entry.bytes !== stats.size) {
      issue(issues, 'public-size-mismatch', `公开文件大小与签发回执不符：${path}`, { file: path })
    }
  }

  for (const path of publicPaths) {
    if (deployed.length && !deployedPaths.has(path)) {
      warnings.push(`公开包存在签发回执未列出的文件：${path}`)
    }
  }

  const mapPaths = new Set()
  const validMapPaths = new Set()
  for (const entry of maps) {
    const path = entry?.path
    if (!isSafeRelativePath(path)) {
      issue(issues, 'unsafe-map-path', `签发回执中的映射路径不安全：${String(path)}`)
      continue
    }
    if (!path.endsWith('.map')) {
      issue(issues, 'invalid-map-path', `私有映射路径没有 .map 后缀：${path}`)
      continue
    }
    if (mapPaths.has(path)) {
      issue(issues, 'duplicate-map-path', `签发回执重复列出私有映射：${path}`)
      continue
    }
    mapPaths.add(path)
    if (await inspectMap(privateDirectory, entry, issues, warnings)) {
      verifiedMaps.push(path)
      validMapPaths.add(path)
    }
  }

  const requiredMaps = new Set()
  for (const path of deployedPaths) {
    if (SCRIPT_EXTENSIONS.includes(extension(path))) requiredMaps.add(expectedMapPath(path))
  }
  for (const path of requiredMaps) {
    if (!validMapPaths.has(path)) {
      missingMaps.push(path)
      issue(issues, 'missing-private-map', `缺少私有映射：${path}`)
    }
  }

  const errorIssues = issues
  const publicErrors = issues.some((item) => [
    'missing-public-directory', 'missing-public-entry', 'missing-public-file', 'invalid-public-file',
    'public-hash-mismatch', 'public-size-mismatch', 'public-symlink', 'unreadable-public-file',
    'public-map-leak', 'public-private-path', 'public-debug-reference',
  ].includes(item.code))
  const publicUsable = publicState.exists && publicState.indexPresent && publicState.missing.length === 0
    && !issues.some((item) => ['missing-public-directory', 'missing-public-entry', 'missing-public-file', 'invalid-public-file', 'public-hash-mismatch', 'public-size-mismatch', 'public-symlink', 'unreadable-public-file'].includes(item.code))
  const publicSafe = publicState.safe && publicUsable
  // 没有可核对的签发回执时，公开包即使能打开也不能当作可信领用依据。
  const publicTrusted = publicSafe && receiptEditionMatches && deployed.length > 0
  const privateDiagnosable = receiptEditionMatches && missingMaps.length === 0
    && verifiedMaps.length >= requiredMaps.size && requiredMaps.size > 0
    && !issues.some((item) => item.code.startsWith('invalid-private') || item.code.startsWith('private-map') || item.code.startsWith('unsafe-map') || item.code === 'edition-mismatch')
  // 任何一个坏交付件都不能算作成功接收：只要还有核对错误，就不进“已接收”。
  const accepted = publicTrusted && privateDiagnosable && errorIssues.length === 0
  const publicBrowsable = publicTrusted
  const status = accepted ? 'accepted' : (publicBrowsable ? 'public-only' : 'rejected')
  const publicDeliverable = publicBrowsable && !publicErrors
  const material = privateDiagnosable
    ? (publicDeliverable ? 'public-and-private' : 'private-only')
    : (publicDeliverable ? 'public-only' : 'unusable')
  const materialLabel = publicDeliverable
    ? (privateDiagnosable ? '公开件及私有映射' : '仅公开件（私有映射缺失）')
    : (privateDiagnosable ? '仅私有映射（公开件不可用）' : '不可用')

  const result = {
    edition,
    directory: root,
    receiptBatch: typeof receipt?.batch === 'string' ? receipt.batch : null,
    accepted,
    status,
    statusLabel: status === 'accepted' ? '已接收' : status === 'public-only' ? '仅公开件' : '未接收',
    ok: accepted,
    publicUsable,
    publicSafe,
    publicTrusted,
    publicBrowsable,
    browsable: publicBrowsable,
    privateDiagnosable,
    locatable: privateDiagnosable,
    privateMapsComplete: privateDiagnosable,
    includesPrivate: privateDiagnosable,
    publicOnly: status === 'public-only',
    claimable: publicBrowsable,
    material,
    materialLabel,
    publicDirectory,
    privateDirectory,
    receipt: {
      path: receiptPath,
      present: Boolean(receipt),
      edition: receipt?.edition ?? null,
      sha256: receiptDigest,
      deployedFiles: deployed.length,
      privateMaps: maps.length,
    },
    files: {
      public: publicState.files,
      missing: publicState.missing,
      deployed: [...deployedPaths],
      maps: [...mapPaths],
      verifiedMaps,
    },
    privateMaps: {
      expected: [...requiredMaps],
      verified: verifiedMaps,
      missing: missingMaps,
      count: maps.length,
    },
    missingMaps,
    references: publicState.references,
    issues: errorIssues.map((item) => item.message),
    issueCodes: [...new Set(errorIssues.map((item) => item.code))],
    issueDetails: errorIssues,
    warnings,
  }
  return result
}

function commonDirectory(paths) {
  if (!paths.length) return process.cwd()
  const [first, ...rest] = paths.map((path) => resolve(path))
  let candidate = resolve(first, '..')
  for (const path of rest) {
    while (!(path === candidate || path.startsWith(candidate + sep))) {
      const parent = dirname(candidate)
      if (parent === candidate) break
      candidate = parent
    }
  }
  return candidate
}

/**
 * 解析一批印次目录。既接受“批次根目录”，也接受一次传入多个印次目录。
 */
export async function resolveBatch(inputs, options = {}) {
  const requested = (inputs.length ? inputs : [options.defaultRoot ?? 'proof-releases']).map((path) => resolve(path))
  const releases = []
  for (const path of requested) {
    if (await pathExists(path)) {
      const stats = await lstat(path)
      if (stats.isFile()) {
        if (path.endsWith('.json')) {
          const manifest = await readJson(path)
          const list = manifest.editions ?? manifest.releases ?? manifest.deliveries ?? []
          if (!Array.isArray(list)) throw new Error(`批次清单 ${path} 没有 editions 列表`)
          for (const item of list) {
            const candidate = typeof item === 'string' ? item : item?.path ?? item?.directory
            if (!candidate) throw new Error(`批次清单 ${path} 中有条目缺少 path`)
            releases.push(resolve(dirname(path), candidate))
          }
          continue
        }
        throw new Error(`不是目录或批次清单：${path}`)
      }
      if (await isReleaseDirectory(path)) {
        releases.push(path)
        continue
      }
      const children = await releaseDirectories(path)
      if (!children.length) throw new Error(`目录中没有印次交付：${path}`)
      releases.push(...children)
      continue
    }
    throw new Error(`目录不存在：${path}`)
  }
  const unique = [...new Set(releases.map((path) => resolve(path)))]
  if (!unique.length) throw new Error('没有找到任何印次交付')
  const root = options.batch ? resolve(options.batch) : commonDirectory(unique)
  return {
    root,
    label: basename(root),
    releases: unique.sort((left, right) => left.localeCompare(right)),
  }
}
