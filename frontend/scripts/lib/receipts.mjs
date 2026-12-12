import { randomUUID } from 'node:crypto'
import { mkdir, readdir } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'

import { pathExists, readJson, verifyRelease, writeJsonAtomic } from './proof-release.mjs'

const RECEIPTS = 'receipts'

function stamp(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, '-')
}

export function receiptRoot(batchRoot) {
  return join(resolve(batchRoot), RECEIPTS)
}

function publicClaimEligible(result) {
  return Boolean(result.publicUsable && result.publicSafe && result.publicTrusted)
}

function privateEligible(result) {
  return Boolean(result.privateDiagnosable)
}

function receptionStatus(result) {
  return result.status
}

function statusLabel(status) {
  if (status === 'accepted') return '已接收（公开件与私有映射完整）'
  if (status === 'public-only') return '部分接收（仅公开件，私有映射待补）'
  return '未接收'
}

export function summarizeReception(results) {
  const editions = results.map((result) => {
    const status = receptionStatus(result)
    return {
      edition: result.edition,
      directory: result.directory,
      status,
      statusLabel: statusLabel(status),
      publicUsable: result.publicUsable,
      publicSafe: result.publicSafe,
      publicBrowsable: result.publicBrowsable,
      privateDiagnosable: result.privateDiagnosable,
      includesPrivate: result.includesPrivate,
      publicOnly: status === 'public-only',
      accepted: status === 'accepted',
      rejected: status === 'rejected',
      claimable: publicClaimEligible(result),
      locatable: privateEligible(result),
      material: result.material,
      materialLabel: result.materialLabel,
      missingMaps: result.missingMaps,
      receiptEdition: result.receipt.edition,
      publicFiles: result.files.deployed,
      issues: result.issues,
      issueCodes: result.issueCodes,
    }
  })
  return {
    editions,
    accepted: editions.filter((item) => item.accepted).map((item) => item.edition),
    publicOnly: editions.filter((item) => item.publicOnly).map((item) => item.edition),
    rejected: editions.filter((item) => item.rejected).map((item) => item.edition),
    claimable: editions.filter((item) => item.claimable).map((item) => item.edition),
    locatable: editions.filter((item) => item.locatable).map((item) => item.edition),
    counts: {
      total: editions.length,
      accepted: editions.filter((item) => item.accepted).length,
      publicOnly: editions.filter((item) => item.publicOnly).length,
      rejected: editions.filter((item) => item.rejected).length,
    },
  }
}

async function readBatchReceipt(root, batchId) {
  const directory = receiptRoot(root)
  if (!await pathExists(directory)) return null
  const entries = await readdir(directory)
  const candidate = entries
    .filter((name) => name.startsWith('batch-') && name.endsWith('.json'))
    .sort()
  if (batchId) {
    const exact = `batch-${batchId}.json`
    if (candidate.includes(exact)) return readJson(join(directory, exact))
    return null
  }
  if (!candidate.length) return null
  return readJson(join(directory, candidate[candidate.length - 1]))
}

/**
 * 批量接收：逐个印次核对，不因同批另一个坏件而放过，也不因一个坏件而抹掉好件。
 * 记录按批次追加尝试，先前接收结果保留在 history 中。
 */
export async function receiveBatch(batch, options = {}) {
  if (!batch?.releases?.length) throw new Error('批量接收至少需要一个印次交付')
  const root = resolve(options.root ?? batch.root)
  const batchId = options.batchId || `${stamp()}-${(batch.label || 'batch').replace(/[^a-zA-Z0-9_-]+/g, '-')}`
  const results = []
  for (const directory of batch.releases) {
    results.push(await verifyRelease(directory))
  }
  const summary = summarizeReception(results)
  const at = new Date().toISOString()
  const previous = await readBatchReceipt(root, batchId)
  const previousState = previous?.editionState
  const editionHistory = previousState && !Array.isArray(previousState)
    ? Object.fromEntries(Object.entries(previousState).map(([key, value]) => [key, {
        ...value,
        history: Array.isArray(value.history) ? [...value.history] : [],
      }]))
    : {}
  for (const result of results) {
    const key = result.edition
    const entry = editionHistory[key] ?? { edition: key, firstSeenAt: at, history: [] }
    const status = receptionStatus(result)
    entry.latest = {
      at,
      status,
      statusLabel: statusLabel(status),
      directory: result.directory,
      publicBrowsable: result.publicBrowsable,
      privateDiagnosable: result.privateDiagnosable,
      claimable: publicClaimEligible(result),
      locatable: privateEligible(result),
      missingMaps: result.missingMaps,
      receiptEdition: result.receipt.edition,
      receiptSha256: result.receipt.sha256,
      issues: result.issues,
    }
    if (status === 'accepted' && !entry.firstAcceptedAt) entry.firstAcceptedAt = at
    entry.history.push(entry.latest)
    editionHistory[key] = entry
  }
  const receipt = {
    schema: 1,
    kind: 'batch-reception',
    batchId,
    label: batch.label || basename(root),
    root,
    at,
    createdBy: options.actor || '值班组',
    vouchers: options.vouchers ?? previous?.vouchers ?? [],
    summary: {
      counts: summary.counts,
      accepted: summary.accepted,
      publicOnly: summary.publicOnly,
      rejected: summary.rejected,
      claimable: summary.claimable,
      locatable: summary.locatable,
    },
    editions: summary.editions,
    history: previous?.history ? [...previous.history, { at, summary: summary.counts }] : [{ at, summary: summary.counts }],
    editionState: editionHistory,
  }
  if (options.write !== false) {
    const directory = receiptRoot(root)
    await mkdir(directory, { recursive: true })
    await writeJsonAtomic(join(directory, `batch-${batchId}.json`), receipt)
    await writeJsonAtomic(join(directory, 'latest.json'), { kind: 'latest-batch', batchId, at })
  }
  return { ...receipt, batchId, results }
}

export async function latestBatchReceipt(root, batchId) {
  return readBatchReceipt(resolve(root), batchId)
}

function normalizeRole(role) {
  const value = String(role ?? '').trim().toLowerCase()
  if (['print', 'press', '印务', '印刷'].includes(value)) return 'print'
  if (['maintenance', 'repair', '维修', '维护'].includes(value)) return 'maintenance'
  return ''
}

export async function readVoucher(path) {
  if (!path) return null
  const voucher = await readJson(resolve(path))
  const role = normalizeRole(voucher.role ?? voucher.actorRole ?? voucher.side)
  if (!role) throw new Error(`签据 ${path} 没有可识别的角色（print / maintenance）`)
  return {
    ...voucher,
    id: voucher.id || basename(path),
    role,
    roleLabel: role === 'print' ? '印务' : '维修',
    edition: voucher.edition ?? voucher.editionId ?? null,
    batchId: voucher.batchId ?? voucher.batch ?? null,
    orderId: voucher.orderId ?? voucher.order ?? null,
  }
}

async function claimFiles(root) {
  const directory = receiptRoot(root)
  if (!await pathExists(directory)) return []
  return (await readdir(directory)).filter((name) => name.startsWith('claim-') && name.endsWith('.json'))
}

export async function listClaims(root, filters = {}) {
  const directory = receiptRoot(root)
  const files = await claimFiles(root)
  const claims = []
  for (const name of files) {
    const claim = await readJson(join(directory, name))
    if (filters.edition && claim.edition !== filters.edition) continue
    if (filters.orderId && claim.orderId !== filters.orderId) continue
    claims.push(claim)
  }
  return claims.sort((left, right) => left.createdAt.localeCompare(right.createdAt))
}

export async function readClaim(root, claimId) {
  const path = join(receiptRoot(root), `claim-${claimId}.json`)
  if (!await pathExists(path)) throw new Error(`找不到领用回执 ${claimId}`)
  return readJson(path)
}

async function saveClaim(root, claim) {
  await mkdir(receiptRoot(root), { recursive: true })
  const path = join(receiptRoot(root), `claim-${claim.claimId}.json`)
  await writeJsonAtomic(path, claim)
  return path
}

function requireOrder(orderId) {
  if (!orderId || !String(orderId).trim()) throw new Error('领用必须落在原单上，请提供 --order')
  return String(orderId).trim()
}

function matchVoucher(voucher, result, options) {
  if (voucher) {
    // 角色先判：维修签据无论单号如何都不能顶替公开领用。
    if (voucher.role !== 'print') {
      throw new Error(`维修签据 ${voucher.id} 只能用于私有资料查验，不能作为公开件领用凭据`)
    }
    if (voucher.edition && voucher.edition !== result.edition) {
      throw new Error(`签据 ${voucher.id} 属于印次 ${voucher.edition}，不能用于 ${result.edition}`)
    }
    const labels = options.batchLabels ?? (options.batchLabel ? [options.batchLabel] : [])
    if (voucher.batchId && labels.length && !labels.includes(voucher.batchId)) {
      throw new Error(`签据 ${voucher.id} 属于批次 ${voucher.batchId}，不能用于 ${labels.join('、')}`)
    }
    if (voucher.orderId && voucher.orderId !== options.orderId) {
      throw new Error(`签据 ${voucher.id} 对应原单 ${voucher.orderId}，与本次 ${options.orderId} 不符`)
    }
    return voucher
  }
  const role = normalizeRole(options.role) || 'print'
  if (role !== 'print') throw new Error('公开件领用必须使用印务签据；维修签据不能照搬公开领用资格')
  return null
}

/**
 * 从原单领取公开件。
 * - independent：印务正式领用；缺私有映射时把缺图留成维修补验。
 * - preview：暂缓认定未过联合核对的签据，只作试阅，不当成正式领取。
 * 两种结果都保留原单和印次，后续可在补齐映射后从原单续办。
 */
export async function claimPublic(batch, options = {}) {
  const orderId = requireOrder(options.orderId)
  if (!batch?.releases?.length) throw new Error('领用需要至少一个印次交付')
  const target = options.edition
    ? batch.releases.find((directory) => verifyEditionName(directory) === options.edition)
    : null
  const directory = target || options.directory
  if (!directory) {
    throw new Error(`本次批次没有印次 ${options.edition ?? ''}，可用印次：${batch.releases.map(verifyEditionName).join('、')}`)
  }
  const result = await verifyRelease(directory)
  const voucher = matchVoucher(options.voucher, result, {
    ...options,
    batchLabels: [batch.label, result.receiptBatch].filter(Boolean),
  })
  if (!(result.publicUsable && result.publicSafe && result.publicTrusted)) {
    throw new Error(`印次 ${result.edition} 的公开件不可领用：${result.issues.join('；') || '公开包不完整'}`)
  }
  const mode = options.mode || 'independent'
  if (!['independent', 'preview'].includes(mode)) throw new Error('领用方式只能是 independent（独立领用）或 preview（待验试阅）')
  if (mode === 'preview' && !result.missingMaps.length) {
    throw new Error('该印次私有映射已齐全，无需以试阅挂起，请按独立领用办理')
  }
  const existing = await listClaims(batch.root, { orderId, edition: result.edition })
  const ordered = existing.filter((claim) => claim.orderId === orderId)
  if (ordered.some((claim) => claim.status === 'claimed')) {
    throw new Error(`印次 ${result.edition} 在原单 ${orderId} 已有正式领用回执 ${ordered.find((claim) => claim.status === 'claimed').claimId}`)
  }
  if (ordered.some((claim) => claim.status === 'preview')) {
    throw new Error(`印次 ${result.edition} 在原单 ${orderId} 已有${ordered.find((claim) => claim.status === 'preview').statusLabel}，请从原单续办`)
  }
  const claimId = options.claimId || `${stamp()}-${randomUUID().slice(0, 8)}`
  const at = new Date().toISOString()
  const missingMaps = result.missingMaps
  const claim = {
    schema: 1,
    kind: 'public-claim',
    claimId,
    orderId,
    edition: result.edition,
    directory: result.directory,
    publicDirectory: result.publicDirectory,
    batchRoot: batch.root,
    batchLabel: result.receiptBatch || batch.label,
    mode,
    modeLabel: mode === 'preview' ? '待验试阅' : '独立领用',
    status: mode === 'preview' ? 'preview' : 'claimed',
    statusLabel: mode === 'preview' ? '待验试阅（非正式领取）' : '已由印务领用',
    priorMode: null,
    actedBy: options.actor || voucher?.holder || '印务组',
    role: 'print',
    voucher: voucher ? { id: voucher.id, holder: voucher.holder ?? null, arrivedAt: voucher.arrivedAt ?? null } : null,
    receiptEdition: result.receipt.edition,
    receiptSha256: result.receipt.sha256,
    publicFiles: result.files.deployed,
    missingMaps,
    mapStatus: missingMaps.length ? 'maintenance-recheck' : 'closed',
    mapStatusLabel: missingMaps.length ? '缺图留维修补验' : '映射已齐',
    formalClaim: mode === 'independent',
    previewOnly: mode === 'preview',
    createdAt: at,
    continuations: [],
  }
  if (options.write !== false) await saveClaim(batch.root, claim)
  return claim
}

function verifyEditionName(directory) {
  return basename(directory)
}

/**
 * 在补齐私有映射后，从同一原单续办。
 * 之前的独立领用与待验试阅都保留在 priorMode，回执可分清。
 */
export async function continueClaim(batch, claimId, options = {}) {
  const root = resolve(options.root ?? batch.root)
  const claim = await readClaim(root, claimId)
  if (claim.status === 'claimed' && claim.mapStatus === 'closed') {
    throw new Error(`领用回执 ${claimId} 已办结正式领取，不能重复续办`)
  }
  const orderId = requireOrder(options.orderId ?? claim.orderId)
  if (orderId !== claim.orderId) throw new Error(`续办必须回到原单 ${claim.orderId}，不能改挂到 ${orderId}`)
  let voucher = options.voucher ?? null
  if (voucher) {
    if (voucher.role !== 'print') throw new Error('公开件续办须由持印务签据的人办理')
    if (voucher.edition && voucher.edition !== claim.edition) {
      throw new Error(`签据 ${voucher.id} 属于印次 ${voucher.edition}，与原单印次 ${claim.edition} 不符`)
    }
    if (voucher.orderId && voucher.orderId !== claim.orderId) {
      throw new Error(`签据 ${voucher.id} 对应原单 ${voucher.orderId}，与原单 ${claim.orderId} 不符`)
    }
  }
  const directory = claim.directory
  const result = await verifyRelease(directory)
  if (result.edition !== claim.edition) throw new Error('印次目录已变化，无法按原回执续办')
  if (!result.privateDiagnosable) {
    throw new Error(`印次 ${claim.edition} 的私有映射仍未补齐：${result.missingMaps.join('、') || result.issues.join('；')}`)
  }
  if (!(result.publicUsable && result.publicSafe && result.publicTrusted)) {
    throw new Error(`印次 ${claim.edition} 的公开件已不可用，不能续办正式领取`)
  }
  const priorMode = claim.mode
  const at = new Date().toISOString()
  const action = {
    at,
    action: claim.previewOnly ? 'first-formal-claim' : 'continue-after-map-review',
    actionLabel: claim.previewOnly ? '补齐映射后首次正式领取' : '补齐映射后继续办理',
    priorMode,
    priorModeLabel: claim.modeLabel,
    actedBy: options.actor || voucher?.holder || claim.actedBy,
    voucher: voucher ? { id: voucher.id, holder: voucher.holder ?? null } : null,
    receiptEdition: result.receipt.edition,
    receiptSha256: result.receipt.sha256,
    missingMaps: result.missingMaps,
    mapStatus: 'closed',
  }
  const updated = {
    ...claim,
    mode: 'independent',
    modeLabel: '独立领用',
    status: 'claimed',
    statusLabel: claim.previewOnly
      ? '已补首次正式领取'
      : claim.priorMode === 'preview'
        ? '已由印务领用（试阅转正式）'
        : '已由印务领用（缺图补验完成）',
    formalClaim: true,
    previewOnly: false,
    priorMode,
    priorModeLabel: claim.modeLabel,
    previewWasProvisional: priorMode === 'preview',
    mapStatus: 'closed',
    mapStatusLabel: '映射已补齐',
    updatedAt: at,
    continuations: [...(claim.continuations ?? []), action],
  }
  if (options.write !== false) await saveClaim(root, updated)
  return { claim: updated, action, verification: result }
}

/** 维修角色单独查验私有映射；不借用公开件领用资格。 */
export async function inspectPrivate(directory, options = {}) {
  const result = await verifyRelease(directory)
  if (options.requireClaim) {
    const claim = await readClaim(options.root ?? options.batchRoot, options.requireClaim)
    if (claim.edition !== result.edition) throw new Error('回执印次与查验印次不符')
  }
  return {
    edition: result.edition,
    directory: result.directory,
    role: 'maintenance',
    roleLabel: '维修',
    privateDiagnosable: result.privateDiagnosable,
    locatable: result.privateDiagnosable,
    publicUsable: result.publicUsable,
    publicSafe: result.publicSafe,
    publicClaimed: options.publicClaimed ?? false,
    missingMaps: result.missingMaps,
    verifiedMaps: result.privateMaps.verified,
    receiptEdition: result.receipt.edition,
    receiptSha256: result.receipt.sha256,
    issues: result.issues,
  }
}

export { receptionStatus, statusLabel, normalizeRole, publicClaimEligible, privateEligible }
