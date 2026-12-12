# 试卷审校编辑台

编辑试卷题目，标注审校意见与修改痕迹，保存后可按版本对比审校过程。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 题目编辑 | `question` | 题目编辑 | 题目标题、题目正文、试卷编号 |
| 选项编排 | `option` | 选项编排 | 题目编号、选项编号、选项内容 |
| 答案设置 | `answer` | 答案设置 | 题目编号、正确答案、评分规则 |
| 审校意见 | `correction` | 审校意见 | 题目编号、意见类型、意见内容 |
| 知识点标注 | `knowledge` | 知识点标注 | 题目编号、知识点名称、认知层次 |
| 难度等级 | `difficulty` | 难度等级 | 题目编号、预估难度、区分度指标 |
| 试卷组合 | `paper` | 试卷组合 | 试卷编号、组卷方案、总分值 |
| 修改痕迹 | `trace` | 修改痕迹 | 题目编号、修改前文本、修改后文本 |
| 题目来源 | `origin` | 题目来源 | 题目编号、来源年份、原始出处 |
| 复核记录 | `review` | 复核记录 | 题目编号、复核结论、复核日期 |
| 题型分类 | `type` | 题型分类 | 分类名称、答题方式、计分规则 |
| 版面排布 | `layout` | 版面排布 | 试卷编号、题目顺序、页面对应 |
| 密封信息 | `seal` | 密封信息 | 试卷编号、密级标签、启用时间 |
| 印制登记 | `print` | 印制登记 | 试卷编号、印刷数量、领用单位 |
| 回收记录 | `recall` | 回收记录 | 试卷编号、回收数量、销毁日期 |
| 审校交接 | `handover` | 审校交接 | 试卷编号、交出审校员、接手审校员 |
| 统计报表 | `report` | 统计报表 | 试卷编号、审校通过率、平均难度 |
| 质量稽核 | `audit` | 质量稽核 | 试卷编号、稽核结论、稽核日期 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `exam-proof-desk:entries` 这一项，或调用 `resetModule(模块)`。

## 印制校样与构建交付

在「印制校样」登记试卷号、题号、正文和用途。校样预览保留段落、强调和列表，按题准印或退回。选择签发试卷后，下载的考生校样只包含该卷用途为考生且已准印的题目，内部备注保留在本地工作台。

维护人员在 `frontend` 目录执行 `INTERNAL_DEBUG=1 npm run build`，然后执行 `npm run publish-proof -- EDITION-01` 生成一次印次交付。部署只使用 `proof-releases/EDITION-01/public`。同一印次的 `private` 保存构建调试资料和签发回执，应留在维护端。已签发印次目录不会被同名指令覆盖。维护人员可以执行 `npm run locate-proof -- proof-releases/EDITION-01 assets/<脚本名>.js <行号> <列号>`，按签发回执核对脚本和调试资料并定位源码。

### 值班批量接收

一次签发多个印次后，值班组用批量接收核对同批交付，不再只看命令回显的印次和文件计数：

```bash
# 同批两份印次逐个核对，回执写在批次目录的 receipts/ 下
npm run receive-batch -- proof-releases
npm run receive-batch -- proof-releases --batch-id SHIFT-1212 --actor 夜班
```

- 每个印次单独给出接收结论：`已接收（公开件与私有映射完整）`、`部分接收（仅公开件，私有映射待补）`、`未接收`，并分别标出是否可领公开件、是否可定位私有源码及缺哪些映射。
- 只要某个印次还有核对错误，它就不会被记作已接收；同批另一个正常交付不受影响。
- 公开包含 `sourceMappingURL` 等调试引用、私有映射混入公开目录、回执哈希不符、回执印次不符等都会使该印次不可领取。
- 补齐映射后用同一 `--batch-id` 再接收，`receipts/batch-<批次>.json` 会保留每轮 `history` 和每个印次的 `firstAcceptedAt`，先前已启用的印次仍可按原回执诊断。

样件与领用演练：

```bash
npm run sample-handover             # 生成 samples/handover-batch（两份印次 + 两张签据）
npm run receive-batch -- samples/handover-batch --batch-id SHIFT-1212
npm run receive-batch -- samples/handover-batch --batch-id SHIFT-1212 --report samples/handover-batch/handover-report.json
```

工作台的「值班接收」页面载入这份报告后，按印次列出接收结论、实际材料（公开件 / 公开件及私有映射）、能否领公开件、能否定位私有源码，以及每张原单上的领用状态（未领用、待验试阅、正式领取、补图后续办）和先前状态。

### 原单领用与维修查验

公开件与私有资料分开办理：印务按接收结果领公开件，维修单独查验私有映射。

```bash
# 印务独立领用（缺图时把缺图留成维修补验）
node scripts/proof-claim.mjs claim samples/handover-batch --edition EDITION-02 \
  --order ORDER-2026-1212 --voucher samples/handover-batch/vouchers/print-AFTER-SHIFT.json

# 暂缓认定未过联合核对的印务签据，先按待验试阅挂起
node scripts/proof-claim.mjs claim samples/handover-batch --edition EDITION-02 \
  --order ORDER-2026-1212 --mode preview --voucher samples/handover-batch/vouchers/print-AFTER-SHIFT.json

# 维修角色单独查验私有映射，不改写公开领用资格
node scripts/proof-claim.mjs inspect samples/handover-batch --edition EDITION-02

# 补齐私有映射后，从同一原单续办
node scripts/attach-map.mjs samples/handover-batch/EDITION-02 assets/app.js ../src/edition-two.ts
npm run receive-batch -- samples/handover-batch --batch-id SHIFT-1212
node scripts/proof-claim.mjs continue samples/handover-batch --claim <回执号> --order ORDER-2026-1212
node scripts/proof-claim.mjs list samples/handover-batch --order ORDER-2026-1212

# 定位回到本次领取印次的源码；同批有同名脚本时必须指定印次或回执
npm run locate-proof -- samples/handover-batch assets/app.js 3 20 --edition EDITION-02
npm run locate-proof -- samples/handover-batch assets/app.js 3 20 --claim <回执号>
```

领用回执区分 `independent`（独立领用）与 `preview`（待验试阅，非正式领取），续办后保留 `priorMode`/`priorModeLabel`，界面与回执都能分清先前是正式领取还是试阅。维修签据不能用于公开件领用；维修查验也不会替代印务的领取资格。
