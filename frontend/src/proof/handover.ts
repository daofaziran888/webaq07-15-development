/** 值班接收报告：批次回执 + 领用回执，界面只做展示与归类。 */

export interface EditionReception {
  edition: string
  status: 'accepted' | 'public-only' | 'rejected'
  statusLabel: string
  material: 'public-and-private' | 'public-only' | 'private-only' | 'unusable'
  materialLabel: string
  publicBrowsable: boolean
  privateDiagnosable: boolean
  claimable: boolean
  locatable: boolean
  missingMaps: string[]
  issues: string[]
  receiptEdition: string | null
}

export interface BatchReceipt {
  schema: number
  kind: 'batch-reception'
  batchId: string
  label: string
  at: string
  createdBy: string
  summary: {
    counts: { total: number; accepted: number; publicOnly: number; rejected: number }
    accepted: string[]
    publicOnly: string[]
    rejected: string[]
    claimable: string[]
    locatable: string[]
  }
  editions: EditionReception[]
  history?: { at: string; summary: { total: number; accepted: number; publicOnly: number; rejected: number } }[]
}

export interface PublicClaim {
  schema: number
  kind: 'public-claim'
  claimId: string
  orderId: string
  edition: string
  mode: 'independent' | 'preview'
  modeLabel: string
  status: 'claimed' | 'preview'
  statusLabel: string
  formalClaim: boolean
  previewOnly: boolean
  priorMode: 'independent' | 'preview' | null
  priorModeLabel: string | null
  missingMaps: string[]
  mapStatus: 'closed' | 'maintenance-recheck'
  mapStatusLabel: string
  actedBy: string
  voucher?: { id: string; holder: string | null } | null
  createdAt: string
  updatedAt?: string
  continuations?: { at: string; actionLabel: string; priorModeLabel: string; actedBy: string }[]
}

export interface HandoverReport {
  kind: 'handover-report'
  version: 1
  generatedAt?: string
  batch: BatchReceipt
  claims: PublicClaim[]
}

export type ClaimStage = 'unclaimed' | 'preview' | 'claimed' | 'closed-after-preview' | 'closed-after-claim'

export interface HandoverRow {
  edition: string
  statusLabel: string
  materialLabel: string
  claimable: boolean
  locatable: boolean
  missingMaps: string[]
  issueCount: number
  orderId: string
  stage: ClaimStage
  stageLabel: string
  priorLabel: string
  formalClaim: boolean
  actedBy: string
  voucher: string
  continuationNote: string
}

function stageOf(claim: PublicClaim | undefined): ClaimStage {
  if (!claim) return 'unclaimed'
  if (claim.status === 'preview') return 'preview'
  // 正式领取后才补图续办的，回执会带 priorMode；试阅转正式与独立领用要分开显示。
  if (claim.priorMode === 'preview') return 'closed-after-preview'
  if (claim.continuations?.length) return 'closed-after-claim'
  return 'claimed'
}

function stageLabel(stage: ClaimStage): string {
  switch (stage) {
    case 'preview': return '待验试阅（非正式领取）'
    case 'claimed': return '已由印务正式领用'
    case 'closed-after-preview': return '已补首次正式领取'
    case 'closed-after-claim': return '已由印务领用（缺图补验完成）'
    default: return '未领用'
  }
}

function priorLabelOf(claim: PublicClaim | undefined): string {
  if (!claim?.priorMode) return '—'
  return claim.priorMode === 'preview' ? '先前为待验试阅' : '先前为独立领用'
}

function voucherLabel(claim: PublicClaim | undefined): string {
  if (!claim) return '—'
  const id = claim.voucher?.id ?? '—'
  const holder = claim.voucher?.holder
  return holder ? `${id}（${holder}）` : id
}

/** 同一原单可能有多条同印次回执；取最后更新的一条作为当前状态。 */
export function latestClaimsByOrder(claims: PublicClaim[]): Map<string, PublicClaim> {
  const byKey = new Map<string, PublicClaim>()
  for (const claim of claims) {
    const key = `${claim.orderId}\u0000${claim.edition}`
    const previous = byKey.get(key)
    if (!previous || (claim.updatedAt ?? claim.createdAt) >= (previous.updatedAt ?? previous.createdAt)) {
      byKey.set(key, claim)
    }
  }
  return byKey
}

/** 一个印次可能在多张原单上各有一条回执；优先展示最新更新的那条。 */
export function latestClaimByEdition(claims: PublicClaim[]): Map<string, PublicClaim> {
  const byEdition = new Map<string, PublicClaim>()
  for (const claim of latestClaimsByOrder(claims).values()) {
    const previous = byEdition.get(claim.edition)
    if (!previous || (claim.updatedAt ?? claim.createdAt) >= (previous.updatedAt ?? previous.createdAt)) {
      byEdition.set(claim.edition, claim)
    }
  }
  return byEdition
}

export function buildHandoverRows(report: HandoverReport): HandoverRow[] {
  const latest = latestClaimByEdition(report.claims ?? [])
  return (report.batch?.editions ?? []).map((edition) => {
    const claim = latest.get(edition.edition)
    const stage = stageOf(claim)
    return {
      edition: edition.edition,
      statusLabel: edition.statusLabel,
      materialLabel: edition.materialLabel,
      claimable: edition.claimable,
      locatable: edition.locatable,
      missingMaps: edition.missingMaps ?? [],
      issueCount: edition.issues?.length ?? 0,
      orderId: claim?.orderId ?? '—',
      stage,
      stageLabel: stageLabel(stage),
      priorLabel: priorLabelOf(claim),
      formalClaim: Boolean(claim?.formalClaim),
      actedBy: claim?.actedBy ?? '—',
      voucher: voucherLabel(claim),
      continuationNote: claim?.continuations?.length
        ? claim.continuations.map((item) => `${item.actionLabel}（${item.actedBy}）`).join('；')
        : '—',
    }
  })
}

export function handoverCounts(report: HandoverReport): {
  editions: number
  accepted: number
  publicOnly: number
  rejected: number
  preview: number
  claimed: number
  unclaimed: number
} {
  const rows = buildHandoverRows(report)
  return {
    editions: rows.length,
    accepted: rows.filter((row) => row.statusLabel.startsWith('已接收')).length,
    publicOnly: rows.filter((row) => row.statusLabel.startsWith('部分接收')).length,
    rejected: rows.filter((row) => row.statusLabel === '未接收').length,
    preview: rows.filter((row) => row.stage === 'preview').length,
    claimed: rows.filter((row) => row.formalClaim).length,
    unclaimed: rows.filter((row) => row.stage === 'unclaimed').length,
  }
}

/** 解析值班导出的 JSON；格式不对时给出可读错误，页面不白屏。 */
export function parseHandoverReport(source: string): HandoverReport {
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch {
    throw new Error('文件不是有效的 JSON')
  }
  const value = parsed as Partial<HandoverReport>
  if (!value || value.kind !== 'handover-report' || !value.batch) {
    throw new Error('这不是值班接收报告（缺少 kind=handover-report 或 batch）')
  }
  if (!Array.isArray(value.batch.editions)) throw new Error('接收报告缺少按印次的核对结果')
  if (value.claims !== undefined && !Array.isArray(value.claims)) throw new Error('接收报告的领用回执格式不正确')
  return {
    kind: 'handover-report',
    version: 1,
    generatedAt: value.generatedAt,
    batch: value.batch,
    claims: value.claims ?? [],
  }
}
