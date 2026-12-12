// @vitest-environment node
// @ts-nocheck — 该测试直接驱动 node 脚本，临时目录返回的 JSON 不做静态建模。
import { describe, expect, it } from 'vitest'
import { execFile } from 'node:child_process'
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const project = resolve(__dirname, '../../..')
const scripts = join(project, 'scripts')

async function workspace() {
  const directory = await mkdtemp(join(tmpdir(), 'proof-batch-'))
  await run(process.execPath, [join(scripts, 'sample-handover.mjs'), join(directory, 'batch')], { cwd: project })
  return { directory, batch: join(directory, 'batch') }
}

function cli(script, args) {
  return run(process.execPath, [join(scripts, script), ...args], { cwd: project }).then((result) => result.stdout)
}

describe('值班批量接收与领用核对', () => {
  it('同批两份交付逐条给出接收结果，好坏不互相掩护', async () => {
    const { directory, batch } = await workspace()
    try {
      const output = await cli('receive-batch.mjs', [batch, '--no-write', '--json'])
      const result = JSON.parse(output)
      expect(result.counts).toEqual({ total: 2, accepted: 1, publicOnly: 1, rejected: 0 })
      const first = result.editions.find((item) => item.edition === 'EDITION-01')
      const second = result.editions.find((item) => item.edition === 'EDITION-02')
      expect(first.accepted).toBe(true)
      expect(first.publicBrowsable).toBe(true)
      expect(first.privateDiagnosable).toBe(true)
      expect(second.accepted).toBe(false)
      expect(second.publicOnly).toBe(true)
      expect(second.missingMaps).toEqual(['assets/app.js.map'])
      expect(second.publicBrowsable).toBe(true)
      expect(second.privateDiagnosable).toBe(false)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('公开包带调试映射引用时不能被算作可接收的公开件', async () => {
    const { directory, batch } = await workspace()
    try {
      const script = join(batch, 'EDITION-01/public/assets/app.js')
      const text = await readFile(script, 'utf8')
      await writeFile(script, `${text}\n//# sourceMappingURL=../private/assets/app.js.map\n`)
      const result = JSON.parse(await cli('receive-batch.mjs', [batch, '--no-write', '--json', '--batch-id', 'X']))
      expect(result.counts.accepted).toBe(0)
      const first = result.editions.find((item) => item.edition === 'EDITION-01')
      expect(first.accepted).toBe(false)
      expect(first.claimable).toBe(false)
      expect(first.issueCodes).toContain('public-debug-reference')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('同名脚本按领取印次定位，不串到同批另一份', async () => {
    const { directory, batch } = await workspace()
    try {
      const refused = await run(process.execPath, [join(scripts, 'locate-proof.mjs'), batch, 'assets/app.js', '2', '10'])
        .catch((error) => error)
      expect(String(refused.stderr || refused.message)).toContain('--edition')
      const first = JSON.parse(await cli('locate-proof.mjs', [batch, 'assets/app.js', '3', '20', '--edition', 'EDITION-01']))
      // EDITION-02 还没补映射，定位应明确失败，而不是借用同批 EDITION-01 的映射。
      const blocked = await run(process.execPath, [join(scripts, 'locate-proof.mjs'), batch, 'assets/app.js', '3', '20', '--edition', 'EDITION-02'])
        .catch((error) => error)
      expect(blocked.code).not.toBe(0)
      expect(String(blocked.stderr)).toContain('调试资料')
      await cli('attach-map.mjs', [`${batch}/EDITION-02`, 'assets/app.js', '../src/edition-two.ts'])
      const second = JSON.parse(await cli('locate-proof.mjs', [batch, 'assets/app.js', '3', '20', '--edition', 'EDITION-02']))
      expect(first.source).toContain('edition-one')
      expect(second.source).toContain('edition-two')
      expect(first.edition).toBe('EDITION-01')
      expect(second.edition).toBe('EDITION-02')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('缺映射的印次不能按公开包借用私有定位', async () => {
    const { directory, batch } = await workspace()
    try {
      const failure = await run(process.execPath, [join(scripts, 'locate-proof.mjs'), `${batch}/EDITION-02`, 'assets/app.js', '3', '20'])
        .catch((error) => error)
      expect(failure.code).not.toBe(0)
      expect(String(failure.stderr)).toContain('调试资料')
      const maintenance = await cli('proof-claim.mjs', ['inspect', batch, '--edition', 'EDITION-02'])
      expect(maintenance).toContain('私有映射不可定位')
      expect(maintenance).toContain('不改写公开领用状态')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('先试阅、补图后从原单首次正式领取，回执分清先前状态', async () => {
    const { directory, batch } = await workspace()
    try {
      await cli('receive-batch.mjs', [batch, '--batch-id', 'SHIFT-1212'])
      // 样件签据写在原单 ORDER-2026-1212 上；这里用本测试的原单号重新出一张印务签据。
      const voucherPath = join(directory, 'print-voucher.json')
      const sampleVoucher = JSON.parse(await readFile(join(batch, 'vouchers/print-AFTER-SHIFT.json'), 'utf8'))
      await writeFile(voucherPath, JSON.stringify({ ...sampleVoucher, orderId: 'ORDER-1' }))
      const previewOutput = await cli('proof-claim.mjs', [
        'claim', batch, '--edition', 'EDITION-02', '--order', 'ORDER-1',
        '--mode', 'preview', '--voucher', voucherPath, '--json',
      ])
      const preview = JSON.parse(previewOutput)
      expect(preview.status).toBe('preview')
      expect(preview.formalClaim).toBe(false)
      expect(preview.mapStatus).toBe('maintenance-recheck')
      const premature = await run(process.execPath, [
        join(scripts, 'proof-claim.mjs'), 'continue', batch, '--claim', preview.claimId, '--order', 'ORDER-1',
      ]).catch((error) => error)
      expect(premature.code).not.toBe(0)
      expect(String(premature.stderr)).toContain('仍未补齐')

      await cli('attach-map.mjs', [`${batch}/EDITION-02`, 'assets/app.js', '../src/edition-two.ts'])
      const recheck = JSON.parse(await cli('receive-batch.mjs', [batch, '--batch-id', 'SHIFT-1212', '--json']))
      expect(recheck.counts.accepted).toBe(2)
      const continued = JSON.parse(await cli('proof-claim.mjs', [
        'continue', batch, '--claim', preview.claimId, '--order', 'ORDER-1', '--json',
      ]))
      expect(continued.claim.status).toBe('claimed')
      expect(continued.claim.formalClaim).toBe(true)
      expect(continued.claim.priorMode).toBe('preview')
      expect(continued.claim.priorModeLabel).toBe('待验试阅')
      expect(continued.action.action).toBe('first-formal-claim')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('独立领用缺图印次后再补图续办，同样从原单保留先前独立领用记录', async () => {
    const { directory, batch } = await workspace()
    try {
      const claimed = JSON.parse(await cli('proof-claim.mjs', [
        'claim', batch, '--edition', 'EDITION-02', '--order', 'ORDER-2', '--json',
      ]))
      expect(claimed.status).toBe('claimed')
      expect(claimed.missingMaps).toEqual(['assets/app.js.map'])
      await cli('attach-map.mjs', [`${batch}/EDITION-02`, 'assets/app.js'])
      const continued = JSON.parse(await cli('proof-claim.mjs', [
        'continue', batch, '--claim', claimed.claimId, '--order', 'ORDER-2', '--json',
      ]))
      expect(continued.claim.priorMode).toBe('independent')
      expect(continued.action.action).toBe('continue-after-map-review')
      expect(continued.claim.status).toBe('claimed')
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('维修签据不能替代印务领用，且坏交付件不会因同批好件而被记作接收', async () => {
    const { directory, batch } = await workspace()
    try {
      const maintenanceClaim = await run(process.execPath, [
        join(scripts, 'proof-claim.mjs'), 'claim', batch, '--edition', 'EDITION-02', '--order', 'ORDER-3',
        '--voucher', join(batch, 'vouchers/maintenance-FIRST.json'),
      ]).catch((error) => error)
      expect(maintenanceClaim.code).not.toBe(0)
      expect(String(maintenanceClaim.stderr)).toContain('维修签据')

      await cp(`${batch}/EDITION-01`, `${batch}/EDITION-03`, { recursive: true })
      await rm(`${batch}/EDITION-03/private/receipt.json`)
      const result = JSON.parse(await cli('receive-batch.mjs', [batch, '--no-write', '--json']))
      expect(result.counts.total).toBe(3)
      expect(result.counts.accepted).toBe(1)
      expect(result.editions.find((item) => item.edition === 'EDITION-03').accepted).toBe(false)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
