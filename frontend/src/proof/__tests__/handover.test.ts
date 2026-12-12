import { describe, expect, it } from 'vitest'

import {
  buildHandoverRows,
  handoverCounts,
  latestClaimByEdition,
  parseHandoverReport,
  type HandoverReport,
  type PublicClaim,
} from '@/proof/handover'

function claim(overrides: Partial<PublicClaim>): PublicClaim {
  return {
    schema: 1,
    kind: 'public-claim',
    claimId: 'claim-1',
    orderId: 'ORDER-1',
    edition: 'EDITION-02',
    mode: 'independent',
    modeLabel: '独立领用',
    status: 'claimed',
    statusLabel: '已由印务领用',
    formalClaim: true,
    previewOnly: false,
    priorMode: null,
    priorModeLabel: null,
    missingMaps: [],
    mapStatus: 'closed',
    mapStatusLabel: '映射已齐',
    actedBy: '印务组',
    voucher: null,
    createdAt: '2026-12-12T00:00:00.000Z',
    continuations: [],
    ...overrides,
  }
}

const report: HandoverReport = {
  kind: 'handover-report',
  version: 1,
  batch: {
    schema: 1,
    kind: 'batch-reception',
    batchId: 'SHIFT-1212',
    label: 'batch',
    at: '2026-12-12T00:00:00.000Z',
    createdBy: '夜班',
    summary: {
      counts: { total: 2, accepted: 1, publicOnly: 1, rejected: 0 },
      accepted: ['EDITION-01'],
      publicOnly: ['EDITION-02'],
      rejected: [],
      claimable: ['EDITION-01', 'EDITION-02'],
      locatable: ['EDITION-01'],
    },
    editions: [
      {
        edition: 'EDITION-01',
        status: 'accepted',
        statusLabel: '已接收（公开件与私有映射完整）',
        material: 'public-and-private',
        materialLabel: '公开件及私有映射',
        publicBrowsable: true,
        privateDiagnosable: true,
        claimable: true,
        locatable: true,
        missingMaps: [],
        issues: [],
        receiptEdition: 'EDITION-01',
      },
      {
        edition: 'EDITION-02',
        status: 'public-only',
        statusLabel: '部分接收（仅公开件，私有映射待补）',
        material: 'public-only',
        materialLabel: '仅公开件（私有映射缺失）',
        publicBrowsable: true,
        privateDiagnosable: false,
        claimable: true,
        locatable: false,
        missingMaps: ['assets/app.js.map'],
        issues: ['缺少私有映射：assets/app.js.map'],
        receiptEdition: 'EDITION-02',
      },
    ],
  },
  claims: [],
}

describe('值班接收报告', () => {
  it('逐条显示可公开浏览与可定位私有资料的区别', () => {
    const rows = buildHandoverRows(report)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ edition: 'EDITION-01', claimable: true, locatable: true, materialLabel: '公开件及私有映射' })
    expect(rows[1]).toMatchObject({ edition: 'EDITION-02', claimable: true, locatable: false, materialLabel: '仅公开件（私有映射缺失）' })
    expect(rows[1].missingMaps).toEqual(['assets/app.js.map'])
    expect(handoverCounts(report)).toMatchObject({ editions: 2, accepted: 1, publicOnly: 1, preview: 0 })
  })

  it('待验试阅与独立领用在界面状态上分得清', () => {
    const preview = claim({ claimId: 'p', status: 'preview', statusLabel: '待验试阅（非正式领取）', mode: 'preview', modeLabel: '待验试阅', formalClaim: false, previewOnly: true, mapStatus: 'maintenance-recheck' })
    const withPreview = buildHandoverRows({ ...report, claims: [preview] })
    expect(withPreview[1].stage).toBe('preview')
    expect(withPreview[1].formalClaim).toBe(false)
    expect(withPreview[1].stageLabel).toContain('非正式')

    const continued = claim({
      claimId: 'p',
      status: 'claimed',
      statusLabel: '已补首次正式领取',
      formalClaim: true,
      previewOnly: false,
      priorMode: 'preview',
      priorModeLabel: '待验试阅',
      updatedAt: '2026-12-12T02:00:00.000Z',
      continuations: [{ at: '2026-12-12T02:00:00.000Z', actionLabel: '补齐映射后首次正式领取', priorModeLabel: '待验试阅', actedBy: '印务组' }],
    })
    const [row] = buildHandoverRows({ ...report, claims: [preview, continued] }).slice(1)
    expect(row.stage).toBe('closed-after-preview')
    expect(row.priorLabel).toBe('先前为待验试阅')
    expect(row.formalClaim).toBe(true)
  })

  it('独立领用缺图后续办与试阅续办可区分', () => {
    const continued = claim({
      priorMode: 'independent',
      priorModeLabel: '独立领用',
      continuations: [{ at: '2026-12-12T02:00:00.000Z', actionLabel: '补齐映射后继续办理', priorModeLabel: '独立领用', actedBy: '印务组' }],
      updatedAt: '2026-12-12T02:00:00.000Z',
    })
    const rows = buildHandoverRows({ ...report, claims: [continued] })
    expect(rows[1].stage).toBe('closed-after-claim')
    expect(rows[1].priorLabel).toBe('先前为独立领用')
  })

  it('按更新时间取每个印次的最新回执', () => {
    const old = claim({ claimId: 'old', createdAt: '2026-12-12T00:00:00.000Z' })
    const recent = claim({ claimId: 'recent', createdAt: '2026-12-12T03:00:00.000Z', statusLabel: '已补首次正式领取', priorMode: 'preview' })
    const latest = latestClaimByEdition([old, recent])
    expect(latest.get('EDITION-02')?.claimId).toBe('recent')
  })

  it('拒绝不是值班报告的文件', () => {
    expect(() => parseHandoverReport('{')).toThrow('JSON')
    expect(() => parseHandoverReport('{"kind":"other"}')).toThrow('值班接收报告')
    expect(() => parseHandoverReport('{"kind":"handover-report","batch":{}}')).toThrow('按印次')
  })
})
