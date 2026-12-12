<template>
  <section class="page">
    <header class="page-head">
      <div>
        <h2>值班接收</h2>
        <p class="page-desc">按印次逐条核对同批交付：收到的是可公开浏览的材料，还是也含可定位的私有资料。</p>
      </div>
      <div class="page-actions">
        <label class="btn" for="report-file">载入接收报告</label>
        <input id="report-file" class="visually-hidden" type="file" accept="application/json,.json" @change="loadReport">
        <button class="btn ghost" type="button" :disabled="!report" @click="clearReport">清空</button>
      </div>
    </header>

    <p class="hint">
      报告由 <code>npm run receive-batch -- &lt;交付目录&gt; --report handover.json</code> 生成，
      载入后只读核对，不改写任何回执。
    </p>

    <p v-if="error" class="error-text" role="alert">{{ error }}</p>

    <template v-if="report">
      <div class="stat-row">
        <article v-for="card in cards" :key="card.label" class="stat-card">
          <span class="stat-label">{{ card.label }}</span>
          <strong class="stat-value">{{ card.value }}</strong>
        </article>
      </div>

      <table class="data-table" data-testid="handover-table">
        <thead>
          <tr>
            <th>印次</th><th>接收核对</th><th>实际材料</th><th>公开件</th><th>私有定位</th>
            <th>原单</th><th>领用状态</th><th>先前</th><th>经办</th><th>缺私有映射</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.edition" :data-testid="`handover-${row.edition}`" :data-stage="row.stage">
            <td>{{ row.edition }}</td>
            <td>{{ row.statusLabel }}</td>
            <td>{{ row.materialLabel }}</td>
            <td>{{ row.claimable ? '可领' : '不可领' }}</td>
            <td>{{ row.locatable ? '可定位' : '不可定位' }}</td>
            <td>{{ row.orderId }}</td>
            <td>
              <span :class="['stage-badge', row.stage]">{{ row.stageLabel }}</span>
            </td>
            <td>{{ row.priorLabel }}</td>
            <td>{{ row.actedBy }}<template v-if="row.voucher !== '—'"><br><small>{{ row.voucher }}</small></template></td>
            <td>{{ row.missingMaps.length ? row.missingMaps.join('、') : '—' }}</td>
          </tr>
        </tbody>
      </table>

      <section v-if="issues.length" class="panel">
        <h3>核对提醒</h3>
        <ul>
          <li v-for="item in issues" :key="item">{{ item }}</li>
        </ul>
      </section>

      <footer class="page-foot">
        <span>批次 {{ report.batch.batchId }} · {{ report.batch.createdBy }} · {{ report.batch.at }}</span>
        <span v-if="report.generatedAt">报告生成于 {{ report.generatedAt }}</span>
      </footer>
    </template>

    <p v-else class="empty-state">尚未载入接收报告。载入后可逐条核对每个印次的接收结果与领用状态。</p>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'

import {
  buildHandoverRows,
  handoverCounts,
  parseHandoverReport,
  type HandoverReport,
} from '@/proof/handover'

const report = ref<HandoverReport | null>(null)
const error = ref('')

const rows = computed(() => (report.value ? buildHandoverRows(report.value) : []))
const summary = computed(() => (report.value ? handoverCounts(report.value) : null))
const cards = computed(() => {
  const value = summary.value
  if (!value) return []
  return [
    { label: '接收印次', value: value.editions },
    { label: '完整接收', value: value.accepted },
    { label: '仅公开件', value: value.publicOnly },
    { label: '待验试阅', value: value.preview },
    { label: '已正式领用', value: value.claimed },
    { label: '未领用', value: value.unclaimed },
  ]
})
const issues = computed(() => {
  const value = report.value
  if (!value) return []
  return (value.batch.editions ?? [])
    .filter((edition) => (edition.issues?.length ?? 0) > 0)
    .map((edition) => `${edition.edition}：${edition.issues.join('；')}`)
})

async function loadReport(event: Event): Promise<void> {
  error.value = ''
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    report.value = parseHandoverReport(await file.text())
  } catch (cause) {
    report.value = null
    error.value = cause instanceof Error ? cause.message : '报告读取失败'
  }
}

function clearReport(): void {
  report.value = null
  error.value = ''
}
</script>

<style scoped>
.hint { color: #5b6470; font-size: 13px; }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
.stage-badge { display: inline-block; padding: 2px 8px; border-radius: 10px; font-size: 12px; background: #eef1f5; color: #3d4652; }
.stage-badge.preview { background: #fff3d6; color: #8a5a00; }
.stage-badge.claimed,
.stage-badge.closed-after-preview,
.stage-badge.closed-after-claim { background: #e3f4e8; color: #256b3a; }
.stage-badge.unclaimed { background: #f2f3f5; color: #6a737f; }
</style>
