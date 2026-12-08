# 猪猪管家 (Piggy Butler) — 产品与技术规格书 (SPEC.md)

## 1. 产品定位与运行形态
- **产品名称**：猪猪管家（Piggy Butler）
- **运行形态**：Windows 独立桌面客户端，通过 `electron-builder` 打包为**便携版 `.exe`**（双击打开，无需浏览器、无需单独起服务）。
- **核心目标**：
  1. 支持给过去任意一天（精确到天 `YYYY-MM-DD`）补录和日常记录家庭**支出与收入**。
  2. 严格两级分类（`1 个大类 → 1 个专属子标签`）+ **家庭成员归属**（可明确区分同日两笔外卖分别是谁点的）。
  3. 支持**固定周期账单模板**（房贷、房租、工资等，支持一键记入或按月自动生成）与**可选月度预算**（总预算与分类预算预警）。
  4. 交互式统计看板：自由选区间 + 按成员筛选；柱状图在多成员/全部成员视图下**区分各成员消费**，支持点击大类**下钻子标签柱状图**并联动明细，附按月收支趋势对比柱状图。
  5. **AI 家庭财务分析**：支持通用 OpenAI 兼容协议（自定义 Base URL + API Key + Model，含常用预设与连通性测试），结合「家庭财务画像」一键生成结构化诊断建议报告（自动存档），并在报告下方支持**多轮追问**。
  6. **本地数据安全与备份**：SQLite 存储在 Windows `%APPDATA%` 用户目录（升级 `.exe` 不丢数据），支持「打开数据目录」、一键全量备份/恢复（自动剔除 API Key 防泄密）与按区间导出 CSV。

---

## 2. 技术栈与架构约束
- **桌面壳**：Electron（`contextIsolation: true`，`nodeIntegration: false`，`sandbox: false` 仅用于 preload 最小白名单 API，所有文件/数据库/网络请求均在 Main Process 执行）。
- **前端界面**：React 18 + TypeScript + Vite + Tailwind CSS（清爽现代的浅色财务看板风格，中文界面）。
- **图表库**：Apache ECharts（`echarts`）。
- **Markdown 渲染**：`react-markdown` + `remark-gfm`（安全渲染 AI 报告与追问回复，禁用原始 HTML 注入）。
- **本地数据库**：`sql.js`（WebAssembly SQLite）运行于 Electron Main Process。
  - **为什么不用 `better-sqlite3`**：避免 Windows 下 Electron ABI 原生 C++ 编译失败（`node-gyp` / VS Build Tools 依赖），确保 `npm install` 与 `electron-builder` 100% 稳定。
  - **持久化不变量**：每次写操作完成后以**原子写入**方式落盘（先写 `ledger.sqlite.tmp`，再重命名覆盖 `ledger.sqlite`），并启用 `PRAGMA foreign_keys = ON`。
  - **数据目录**：默认 `path.join(app.getPath('userData'), 'ledger.sqlite')`；支持环境变量 `PIGGY_BUTLER_DATA_DIR` 覆盖，方便自动化测试与隔离验证。
- **API Key 加密存储**：Electron `safeStorage`（Windows 底层 DPAPI）加密后以 Base64 存入数据库 `ai_profiles.api_key_encrypted`。
  - **安全不变量**：
    1. 绝不向 Renderer 返回明文 API Key，仅返回 `hasApiKey: boolean` 与脱敏掩码（如 `sk-****1234`）。
    2. 全量备份导出时必须**清空所有 `api_key_encrypted`**，防止备份文件分享时泄露密钥。
    3. 备份恢复时保留当前机器已配置的 `ai_profiles`（或仅恢复不含密钥的配置结构），不破坏已有本地密钥，或在 UI 清晰提示。
- **金额存储不变量**：数据库与后端逻辑一律使用整数**分**（`amount_cents: integer > 0`），彻底杜绝浮点精度误差；前端输入/展示转换为元（最多 2 位小数）。
- **测试框架**：Vitest（覆盖数据库迁移/CRUD、两级分类约束、成员归属、周期模板防重、预算计算、看板统计与成员下钻聚合、备份/CSV 导出、AI 上下文构造与请求处理）。

---

## 3. 数据库 Schema 设计

### 3.1 `members`（家庭成员）
- `id` INTEGER PRIMARY KEY AUTOINCREMENT
- `name` TEXT NOT NULL UNIQUE
- `color` TEXT NOT NULL（十六进制色值，用于柱状图固定配色）
- `sort_order` INTEGER NOT NULL DEFAULT 0
- `is_archived` INTEGER NOT NULL DEFAULT 0
- 默认初始化：`成员A` (`#2563EB`)、`成员B` (`#F59E0B`)、`家庭共用` (`#10B981`)

### 3.2 `categories`（大类）
- `id` INTEGER PRIMARY KEY AUTOINCREMENT
- `type` TEXT NOT NULL CHECK (`type` IN ('expense', 'income'))
- `name` TEXT NOT NULL
- `color` TEXT NOT NULL
- `sort_order` INTEGER NOT NULL DEFAULT 0
- `is_archived` INTEGER NOT NULL DEFAULT 0
- UNIQUE(`type`, `name`)

### 3.3 `subtags`（专属子标签）
- `id` INTEGER PRIMARY KEY AUTOINCREMENT
- `category_id` INTEGER NOT NULL REFERENCES `categories(id)` ON DELETE RESTRICT
- `name` TEXT NOT NULL
- `sort_order` INTEGER NOT NULL DEFAULT 0
- `is_archived` INTEGER NOT NULL DEFAULT 0
- UNIQUE(`category_id`, `name`)

默认预置分类与子标签：
- **支出 (`expense`)**：
  - 食物：外卖、买菜、餐厅聚餐、零食饮料、水果
  - 住房：房租、房贷、水电燃气、物业宽带、家居维修
  - 交通：公共交通、打车、加油充电、停车保养
  - 购物：日用百货、服饰鞋包、数码家电、美妆护肤
  - 娱乐休闲：影音会员、旅游出行、运动健身、游戏爱好
  - 医疗健康：看病挂号、买药保健、体检保险
  - 教育成长：书籍课程、孩子教育、考试培训
  - 人情往来：红包礼金、请客送礼、孝敬长辈
  - 其他支出：杂项支出
- **收入 (`income`)**：
  - 工资薪金：基本工资、绩效奖金、年终奖
  - 副业兼职：兼职收入、项目外包
  - 投资理财：存款利息、基金股票、租金收入
  - 其他收入：报销退款、红包礼金、闲置变现

### 3.4 `transactions`（收支流水）
- `id` INTEGER PRIMARY KEY AUTOINCREMENT
- `type` TEXT NOT NULL CHECK (`type` IN ('expense', 'income'))
- `date` TEXT NOT NULL（严格 `YYYY-MM-DD`，允许过去任意合法日期）
- `amount_cents` INTEGER NOT NULL CHECK (`amount_cents` > 0)
- `category_id` INTEGER NOT NULL REFERENCES `categories(id)`
- `subtag_id` INTEGER NOT NULL REFERENCES `subtags(id)`
- `member_id` INTEGER NOT NULL REFERENCES `members(id)`
- `note` TEXT NOT NULL DEFAULT ''
- `recurring_template_id` INTEGER NULL REFERENCES `recurring_templates(id)` ON DELETE SET NULL
- `recurring_period` TEXT NULL（`YYYY-MM`，用于月度自动生成防重）
- `created_at` TEXT NOT NULL
- `updated_at` TEXT NOT NULL
- 业务不变量：写入/更新前必须在服务层严格校验 `subtag.category_id === category_id` 且 `category.type === type`；不符合必须报错拒绝。
- 索引：`(date)`、`(type, date)`、`(category_id, subtag_id)`、`(member_id)`、部分唯一索引 `UNIQUE(recurring_template_id, recurring_period) WHERE recurring_template_id IS NOT NULL AND recurring_period IS NOT NULL`。

### 3.5 `recurring_templates`（固定周期账单模板）
- `id` INTEGER PRIMARY KEY AUTOINCREMENT
- `name` TEXT NOT NULL
- `type` TEXT NOT NULL CHECK (`type` IN ('expense', 'income'))
- `amount_cents` INTEGER NOT NULL CHECK (`amount_cents` > 0)
- `category_id` INTEGER NOT NULL REFERENCES `categories(id)`
- `subtag_id` INTEGER NOT NULL REFERENCES `subtags(id)`
- `member_id` INTEGER NOT NULL REFERENCES `members(id)`
- `note` TEXT NOT NULL DEFAULT ''
- `day_of_month` INTEGER NOT NULL CHECK (`day_of_month` BETWEEN 1 AND 31)（遇到 2 月或小月自动钳制到当月最后一天）
- `auto_generate` INTEGER NOT NULL DEFAULT 1
- `start_month` TEXT NOT NULL（`YYYY-MM`）
- `is_active` INTEGER NOT NULL DEFAULT 1
- `created_at` TEXT NOT NULL
- `updated_at` TEXT NOT NULL

### 3.6 `budgets`（月度预算）
- `id` INTEGER PRIMARY KEY AUTOINCREMENT
- `month` TEXT NOT NULL（`'DEFAULT'` 表示默认每月通用预算，或 `'YYYY-MM'` 表示特定月份覆盖预算）
- `category_id` INTEGER NULL REFERENCES `categories(id)` ON DELETE CASCADE（`NULL` 表示月度总支出预算，非空表示某支出大类预算）
- `amount_cents` INTEGER NOT NULL CHECK (`amount_cents` > 0)
- 唯一索引：`CREATE UNIQUE INDEX idx_budgets_month_cat ON budgets(month, COALESCE(category_id, 0));`

### 3.7 `ai_profiles`（大模型 API 配置）
- `id` INTEGER PRIMARY KEY AUTOINCREMENT
- `name` TEXT NOT NULL
- `provider_preset` TEXT NOT NULL（`deepseek` | `qwen` | `kimi` | `openai` | `siliconflow` | `ollama` | `custom`）
- `base_url` TEXT NOT NULL
- `model` TEXT NOT NULL
- `api_key_encrypted` TEXT NOT NULL DEFAULT ''
- `is_active` INTEGER NOT NULL DEFAULT 0
- `created_at` TEXT NOT NULL
- `updated_at` TEXT NOT NULL

内置预设：
- DeepSeek: `https://api.deepseek.com/v1`, model `deepseek-chat`
- 通义千问: `https://dashscope.aliyuncs.com/compatible-mode/v1`, model `qwen-plus`
- Kimi (Moonshot): `https://api.moonshot.cn/v1`, model `moonshot-v1-8k`
- OpenAI: `https://api.openai.com/v1`, model `gpt-4o-mini`
- 硅基流动: `https://api.siliconflow.cn/v1`, model `deepseek-ai/DeepSeek-V3`
- 本地 Ollama: `http://127.0.0.1:11434/v1`, model `qwen2.5:7b`（允许无 API Key）
- 自定义: 用户自由填写

### 3.8 `household_profile`（家庭财务画像，单行 id=1）
- `id` INTEGER PRIMARY KEY CHECK (`id` = 1)
- `members_desc` TEXT NOT NULL DEFAULT ''
- `city` TEXT NOT NULL DEFAULT ''
- `savings_goal` TEXT NOT NULL DEFAULT ''
- `extra_context` TEXT NOT NULL DEFAULT ''
- `updated_at` TEXT NOT NULL

### 3.9 `ai_reports` & `ai_messages`（分析报告存档与多轮追问）
- `ai_reports`:
  - `id` INTEGER PRIMARY KEY AUTOINCREMENT
  - `title` TEXT NOT NULL
  - `start_date` TEXT NOT NULL
  - `end_date` TEXT NOT NULL
  - `member_ids_json` TEXT NOT NULL
  - `include_full_details` INTEGER NOT NULL DEFAULT 0
  - `profile_name` TEXT NOT NULL
  - `model_name` TEXT NOT NULL
  - `context_snapshot_json` TEXT NOT NULL（冻结本次分析所用的汇总/上下文数据，供多轮追问持续复用）
  - `report_markdown` TEXT NOT NULL
  - `created_at` TEXT NOT NULL
- `ai_messages`:
  - `id` INTEGER PRIMARY KEY AUTOINCREMENT
  - `report_id` INTEGER NOT NULL REFERENCES `ai_reports(id)` ON DELETE CASCADE
  - `role` TEXT NOT NULL CHECK (`role` IN ('user', 'assistant'))
  - `content` TEXT NOT NULL
  - `created_at` TEXT NOT NULL

---

## 4. 功能页面与核心交互规格

### 4.1 全局布局
- 左侧固定导航栏（220px）：
  - 应用标题「猪猪管家」
  - 醒目主按钮：`+ 记一笔`（全局随时弹窗打开，也可在账单页录入）
  - 5 个一级菜单：
    1. `统计看板`（默认首页）
    2. `账单明细`
    3. `周期与预算`
    4. `AI 财务顾问`
    5. `设置与数据`

### 4.2 统计看板 (`Dashboard`)
1. **顶部筛选栏**：
   - 日期区间：`startDate` ~ `endDate`（支持任意起止日期）+ 快捷按钮：`本月`、`上月`、`近3个月`、`今年`、`全部`。
   - 成员多选筛选：`全部成员` + 各成员胶囊按钮（支持单选或多选切换）。
2. **KPI 汇总卡片**：
   - 区间总支出、区间总收入、区间结余、结余率（总收入为 0 时优雅显示 `--`）。
   - 预算卡片：若当前区间对应单月或包含本月且已配置月度预算，显示当月预算使用进度条；超过 80% 橙色提醒，超过 100% 红色超支预警（并列出超支大类）。
3. **主图表：大类柱状图 + 成员区分 + 子标签下钻**：
   - 支持切换 `支出` / `收入`（默认支出）。
   - 支持切换 `分组对比` / `堆叠总览`（当选中“全部成员”或选中 ≥2 个成员时，每根柱子/每组柱子按成员配色区分消费；Tooltip 明确展示各成员金额、大类总计与占比）。
   - **点击大类柱子下钻**：视图切换为该大类下各**子标签柱状图**（同样保留成员分组/堆叠区分！例如点进「食物」，能直观看到 `外卖`、`买菜` 里成员A和成员B各花了多少）。顶部显示面包屑 `全部分类 > 食物` 和 `返回大类` 按钮。
   - 点击子标签柱子（或大类柱子）时，下方「关联账单明细」自动按当前区间 + 成员 + 选中大类/子标签联动筛选，支持直接编辑或删除。
4. **辅助图表：按月收支趋势对比柱状图**：
   - 展示区间内各月的 `总支出` vs `总收入` 分组柱状图，叠加 `月结余` 折线；若所选区间仅在单月内，自动展示截止该月的近 6 个月趋势（并在副标题注明）。

### 4.3 记一笔弹窗 & 账单明细页 (`Ledger`)
- **快速录入**：
  - 切换 `支出` / `收入` → 级联切换对应大类与子标签。
  - 日期选择器：默认今天，可自由选过去任意年月日。
  - 金额输入（元，正数，最多两位小数）、成员选择、大类 → 子标签选择、备注。
  - 支持「保存并继续记一笔」勾选（保存后保留日期/成员，清空金额与备注，极速补录多笔历史账单）。
- **明细管理**：
  - 按日期区间、类型（全部/支出/收入）、大类、子标签、成员、备注关键词组合筛选。
  - 按日期倒序分页展示，支持编辑、删除（带二次确认）及一键导出当前筛选结果 CSV（UTF-8 with BOM，Excel 打开不乱码）。

### 4.4 周期账单与预算页 (`Recurring & Budgets`)
- **固定周期账单模板**：
  - 新增/编辑/启停/删除模板（如房贷、房租、工资等）。
  - 软件启动时自动检查所有 `is_active=1 AND auto_generate=1` 的模板，对 `start_month` 至当前月份中已到扣款日且尚未生成的月份自动补齐生成（依托 `UNIQUE(recurring_template_id, recurring_period)` 严格防重）。
  - 同时提供「立即记入一笔」按钮，允许用户指定任意日期手动触发入账。
- **月度预算**：
  - 可配置「默认每月预算」或「指定月份预算」：包含总支出预算 + 各支出大类预算。
  - 实时展示所选月份各大类的「已花 / 预算 / 剩余 / 进度条」，超支红色标出。

### 4.5 AI 家庭财务顾问 (`AI Advisor`)
- **顶部控制区**：日期区间选择器、成员筛选、当前模型配置下拉框、勾选「附带完整明细（默认仅发汇总+大额账单）」、`生成分析报告` 按钮。
- **家庭财务画像（可折叠保存）**：家庭成员结构、所在城市、储蓄/消费目标、其他背景说明。
- **报告生成与存档**：
  - Main Process 组装结构化财务上下文（区间收支总额、结余率、预算执行情况、大类与子标签支出排行、各成员消费拆分对比、按月趋势、Top 20 大额账单；若勾选全量明细则附带精简后的流水清单，并做合理上限保护避免超上下文）。
  - 通过标准 OpenAI Chat Completions 接口（`POST {baseUrl}/chat/completions`）调用大模型（支持超时控制与清晰报错）。
  - 生成结构化 Markdown 报告并自动存入 `ai_reports`，左侧展示历史报告列表，可随时回看或删除。
- **多轮追问**：
  - 在当前报告下方提供输入框与对话记录区；追问时自动携带该报告冻结的 `context_snapshot_json` + 初始报告 + 历史追问轮次发送给大模型，回答同样落库持久化。

### 4.6 设置与数据管理 (`Settings`)
- **分类与子标签管理**：增删改支出/收入大类及其专属子标签；若某分类/子标签已有历史账单引用，提示并执行「归档（停用但保留历史显示）」而非物理删除，保护账本完整性。
- **家庭成员管理**：增删改成员名称与图表配色；已有引用时同样走归档保护。
- **大模型 API 配置**：增删改多组 OpenAI 兼容配置、一键填充常用预设、切换默认启用配置、点击「测试连通性」发起轻量请求验证可用性。
- **数据与备份**：
  - 显示当前 SQLite 文件所在目录 + 「打开数据目录」按钮（调用 `shell.openPath`）。
  - 「导出全量备份」：导出带版本戳的 JSON 快照（包含成员、分类、子标签、流水、周期模板、预算、家庭画像、历史 AI 报告与对话，**严格不包含 `api_key_encrypted`**）。
  - 「从备份恢复」：先自动将当前数据库拷贝为 `ledger.pre-restore.<timestamp>.sqlite` 防误操作，再校验备份格式并在事务内全量恢复。
  - 「导出 CSV 账单」：支持选择日期区间导出 UTF-8 BOM CSV。

---

## 5. 里程碑规划（分阶段指挥 Codex 交付）
- **Milestone 1**：Electron + React + TypeScript + Vite + Tailwind + `sql.js` 工程骨架、数据库 schema 与默认种子数据、IPC 类型安全通道、基础 Vitest 测试与启动验证。
- **Milestone 2**：完整收支 CRUD（含过去任意日期补录）、两级分类/成员/设置管理、固定周期账单模板（含自动生成与防重）、月度预算设置与计算，附完整单元测试。
- **Milestone 3**：统计看板页面（区间/成员筛选、KPI 与预算预警卡片、ECharts 大类柱状图含多成员分组/堆叠对比、点击下钻子标签柱状图、按月收支趋势对比柱状图、联动明细表）。
- **Milestone 4**：AI 家庭财务分析（多组 OpenAI 兼容配置 + `safeStorage` 加密 + 连通性测试、家庭画像、一键生成结构化报告与历史存档、报告下方多轮追问），附模拟 HTTP 单测。
- **Milestone 5**：全量备份/恢复（密钥剥离与恢复前自动保护备份）、CSV 导出（UTF-8 BOM）、打开数据目录、UI 细节打磨、全量回归测试、Electron 生产构建与 Windows 便携 `.exe` 打包验收。


---

## 6. Milestone 6 — 法定工作日成员通勤自动记账与一键改方式补差价 (Schema v2)

### 6.1 中国法定工作日历 (`src/shared/workday.ts`)
- **内置离线国务院法定节假日与调休补班表（2025–2027）**：
  - **2025 年（国办发明电〔2024〕12号）**：
    - 放假：`2025-01-01`、`2025-01-28`~`2025-02-04`、`2025-04-04`~`2025-04-06`、`2025-05-01`~`2025-05-05`、`2025-05-31`~`2025-06-02`、`2025-10-01`~`2025-10-08`
    - 调休上班：`2025-01-26`、`2025-02-08`、`2025-04-27`、`2025-09-28`、`2025-10-11`
  - **2026 年（国办发明电〔2025〕7号）**：
    - 放假：`2026-01-01`~`2026-01-03`、`2026-02-15`~`2026-02-23`、`2026-04-04`~`2026-04-06`、`2026-05-01`~`2026-05-05`、`2026-06-19`~`2026-06-21`、`2026-09-25`~`2026-09-27`、`2026-10-01`~`2026-10-07`
    - 调休上班：`2026-01-04`、`2026-02-14`、`2026-02-28`、`2026-05-09`、`2026-09-20`、`2026-10-10`
  - **2027 年（国办发明电〔2026〕10号）**：
    - 放假：`2027-01-01`~`2027-01-03`、`2027-02-05`~`2027-02-13`、`2027-04-03`~`2027-04-05`、`2027-05-01`~`2027-05-05`、`2027-06-09`、`2027-09-15`、`2027-10-01`~`2027-10-07`
    - 调休上班：`2027-01-31`、`2027-02-14`、`2027-05-08`、`2027-09-26`、`2027-10-09`
- **判定优先级**：用户手动覆盖 (`calendar_overrides`) > 内置法定放假日 > 内置调休补班日 > 周一至周五工作日 / 周末休息日。超出内置年份按周一至周五兜底，用户可随时通过覆盖表维护新年度节假日或特殊调休。

### 6.2 数据库无损迁移 (Schema v1 → v2)
- 现有 v1 账本自动无损迁移至 v2，**完整保留全部已有数据**。
- 新增 3 张表：
  1. `commute_rules`：按成员配置固定通勤规则（`id`, `name`, `type='expense'`, `member_id`, `category_id`, `subtag_id`, `amount_cents`, `trips_per_day` IN (1, 2), `slot_labels_json`, `note`, `start_date`, `is_active`, `created_at`, `updated_at`），采用与 `transactions` 相同的复合外键约束保证大类为支出且子标签归属该大类。
  2. `commute_occurrences`：每条规则 × 每个法定工作日 × 每个班次（0=早通勤/日常通勤，1=晚通勤）唯一追踪记录（`id`, `rule_id`, `date`, `slot_index`, `slot_label`, `status` IN ('auto','modified','skipped'), `transaction_id` UNIQUE NULL, `default_category_id`, `default_subtag_id`, `default_amount_cents`, `default_note`, `created_at`, `updated_at`），`UNIQUE(rule_id, date, slot_index)`。
  3. `calendar_overrides`：用户自定义日期覆盖（`date` PRIMARY KEY, `day_type` IN ('workday','holiday'), `note`, `updated_at`）。
- **核心业务不变量**：
  - 启动自动生成、新增/启用规则或修改日历覆盖后，自动为 `start_date` 至今天之间的法定工作日补齐尚未存在的通勤班次，每趟生成独立支出流水。
  - 修改通勤规则仅影响之后新生成的工作日，不篡改历史账单；归档关联成员/分类/子标签时自动暂停对应通勤规则（与周期模板一致）。
  - 删除关联通勤流水（不论通过「跳过」还是明细页「删除」）均将对应 `commute_occurrences` 置为 `skipped` 且 `transaction_id = NULL`，**后续重启绝不重复补回**。
  - 备份导出升级为 `schemaVersion: 2`（包含 3 张通勤/日历表，仍严格剥离 API Key），恢复兼容读取 `schemaVersion: 1` 与 `schemaVersion: 2`。

### 6.3 交互入口与「一键改通勤 + 补差价」
- **配置入口（「周期与预算」页）**：新增「工作日通勤计划」管理卡片（按成员增删改启停规则，支持每日 1 趟或早/晚 2 趟）以及「法定节假日与调休设置」面板（查询任意日期的工作日属性、增删自定义工作日/休息日覆盖）。
- **日常快捷入口**：
  1. **「今日通勤」快捷条**：在「统计看板」与「账单明细」顶部，当存在启用的通勤规则且当日有通勤安排（法定工作日或已有当日记录）时展示，列出当日各成员早/晚班次状态与一键「改通勤」「跳过」「恢复默认」按钮。
  2. **账单明细行尾「改通勤」按钮**：所有关联通勤班次的流水行尾直接提供「改通勤」快捷按钮（看板关联明细与账单明细页均生效）。
- **「改通勤」弹窗**：
  - 展示成员、日期、班次及原默认方案（如 `原默认：公共交通 ¥6.00`）。
  - 支持一键切换支出大类与子标签（胶囊快捷点选 `打车 / 公共交通 / 加油充电 / 停车保养` 等）。
  - **实付总额与差价双向联动输入**：输入实付总额（如 `27.80`）自动显示补差价（`+¥21.80`），或直接输入差价（如 `+21.80` / `-2.00`）自动算出实付总额（整数分计算，无浮点漂移）。
  - 确认后**原地更新该笔流水**（标签、金额与备注同步更新），并支持一键「恢复默认通勤」或「跳过本次（请假/居家）」。


---

## 7. Milestone 7 — 冰箱 / 冰柜食材出入库管理与账本双向联动 (Schema v3)

### 7.1 存储分区与食材小类（完全可自定义）
- **存储分区 (`storage_zones`)**：
  - 预置 4 个默认分区，支持完全自定义增删改排序（如拆分为 `冰柜1层`、`冰柜2层` 独立 Tab）；有批次引用时走归档保护。
  - 字段：`id`, `name` (UNIQUE), `temp_type` IN (`'chilled'`, `'frozen'`, `'deep_freeze'`, `'ambient'`), `expiry_warn_days` INTEGER (>0), `best_before_warn_days` INTEGER (>=0), `sort_order`, `is_archived`。
  - 默认预置与默认临期预警阈值：
    1. `冰箱冷藏` (`chilled`): `expiry_warn_days = 2`, `best_before_warn_days = 1`
    2. `冰箱冷冻` (`frozen`): `expiry_warn_days = 7`, `best_before_warn_days = 7`
    3. `冰柜` (`deep_freeze`): `expiry_warn_days = 14`, `best_before_warn_days = 14`
    4. `常温保存` (`ambient`): `expiry_warn_days = 7`, `best_before_warn_days = 7`
- **食材小类 (`food_categories`)**：
  - 预置 10 类：`肉禽蛋`、`海鲜水产`、`蔬菜`、`水果`、`速冻半成品`、`奶制品饮料`、`零食干货`、`熟食剩菜`、`调味料`、`其他`，支持自定义增删改排序与归档保护。
  - 提供按温区快捷天数推算按钮（如 `+3天 / +7天 / +14天 / +30天 / +90天 / +180天`）。

### 7.2 批次模型与完整出入库 / 拆分移库 (Schema v2 → v3 无损迁移)
- 现有 v2 账本启动时无损迁移至 v3，完整保留全部已有数据与自增序列。
- 新增 4 张表：`storage_zones`、`food_categories`、`inventory_batches`、`inventory_movements`。
- **`inventory_batches` 核心字段**：
  - `id`, `name`, `zone_id` (REFERENCES `storage_zones`), `food_category_id` (REFERENCES `food_categories`), `inbound_date` (`YYYY-MM-DD`), `initial_weight_g` (INTEGER > 0), `remaining_weight_g` (INTEGER >= 0 AND <= `initial_weight_g`), `initial_count` (INTEGER NULL > 0), `remaining_count` (INTEGER NULL >= 0), `count_unit` (TEXT DEFAULT `''`, 如 `袋`/`盒`/`块`/`瓶`), `best_before_date` (`YYYY-MM-DD` NULL), `expiry_date` (`YYYY-MM-DD` NULL), `cost_cents` (INTEGER NULL >= 0), `transaction_id` (INTEGER NULL REFERENCES `transactions(id)` ON DELETE SET NULL), `source_batch_id` (INTEGER NULL REFERENCES `inventory_batches(id)` ON DELETE SET NULL), `status` IN (`'active'`, `'consumed'`, `'discarded'`), `note`, `created_at`, `updated_at`, `closed_at` (TEXT NULL)。
- **`inventory_movements` 核心字段**：
  - `id`, `batch_id` (REFERENCES `inventory_batches(id)` ON DELETE CASCADE), `action` IN (`'inbound'`, `'consume'`, `'discard'`, `'transfer_out'`, `'transfer_in'`, `'adjust'`), `date` (`YYYY-MM-DD`), `weight_delta_g` (INTEGER), `count_delta` (INTEGER NULL), `related_zone_id` (INTEGER NULL REFERENCES `storage_zones(id)`), `related_batch_id` (INTEGER NULL REFERENCES `inventory_batches(id)` ON DELETE SET NULL), `note`, `created_at`。
- **核心操作不变量**：
  - **部分取用 (`consume`)**：扣减指定 `weight_g`（及可选 `count`），写入 `consume` 流水；当剩余重量归 0 时自动将批次状态置为 `'consumed'` 并记录 `closed_at`。
  - **过期丢弃 (`discard`)**：将剩余重量清零（或丢弃指定克重，清零时状态置为 `'discarded'`），写入 `discard` 流水；按比例折算浪费金额（`Math.round(cost_cents * discarded_g / initial_weight_g)`）用于本月浪费统计。
  - **整批或拆分移库 (`transfer`)**：
    - 整批移库：原地更新 `zone_id` 与可选新的 `best_before_date` / `expiry_date`，记录移库流水；
    - 拆分移库（如从 `冰柜` 取出 `500g` 移入 `冰箱冷藏` 解冻）：原批次扣减 `500g`（及可选份数与按比例扣减剩余成本）并记 `transfer_out`，同时在目标分区创建新子批次（`source_batch_id = 原批次id`，`initial_weight_g = remaining_weight_g = 500`，沿用或更新解冻后的到期日，继承原 `transaction_id` 与按比例分摊的 `cost_cents`）并记 `transfer_in`。

### 7.3 四级颜色预警算法 (`src/shared/inventory.ts`)
- **已存储天数**：`max(0, diffDays(today, inbound_date))`。
- **4 级状态判定（按严格优先级）**：
  1. `expired`（🔴 红色）：`expiry_date` 存在且 `today > expiry_date`（`已过期 X 天`）；
  2. `expiring`（🟠 橙色）：`expiry_date` 存在且 `0 <= diffDays(expiry_date, today) <= zone.expiry_warn_days`（`剩 X 天到期` / `今日到期`）；
  3. `best_before`（🟡 琥珀黄）：未触发红/橙，且 `best_before_date` 存在且 `diffDays(best_before_date, today) <= zone.best_before_warn_days`（已过显示 `已过最佳赏味期 X 天`，临近显示 `距最佳赏味剩 X 天`）；
  4. `fresh`（🟢 绿色）：其余在库批次（含未设日期批次，温和标注 `未设到期日`）。
- 左侧导航栏「食材库存」入口实时显示红 + 橙在库件数角标。

### 7.4 与账本和 AI 顾问的双向轻量联动
- **在「+ 记一笔」联动入库**：新建支出时（选「食物」大类时醒目提示，其他支出大类也可手动勾选），勾选「同时入库到食材库」可录入 **1 件或多件食材**（默认带入备注与金额，点 `+ 再加一样` 拆分多件分入不同存储区），账单与全部入库批次在同一数据库事务中原子提交。
- **在「食材库存」独立入库**：支持不记账直接入库，也支持可选填金额并勾选「顺带记一笔支出」原子写入账本并关联 `transaction_id`。
- **AI 清冰箱 / 备菜与囤货建议**：复用现有 `ai_profiles`（当前默认模型）与 `household_profile`，发送当前在库食材清单（按红/橙/黄/绿紧迫度排序，含分区、克重、已存天数、剩余保质/赏味天数）及近 30 天消耗/丢弃浪费摘要，一键生成安全 Markdown 建议（今晚清冰箱菜单、优先消耗清单、采购避坑建议）。
- **备份与恢复**：升级导出为 `schemaVersion: 3`（含食材库 4 张表，严格剥离 API Key），恢复完全兼容 `schemaVersion: 1 | 2 | 3`。


---

## 8. Milestone 8 — 公积金与房贷规划 / 在还房贷追踪 (Schema v4)

### 8.1 利率预设与精确计算引擎 (`src/shared/mortgage.ts`)
- **金额与利率精度不变量**：
  - 所有金额一律使用整数分（`cents`），利率使用千分比整数 **`rate_milli_pct`**（`1% = 1000`，例如 `2.60% = 2600`、`3.075% = 3075`、`3.50% = 3500`），精确表达中国官方公积金利率小数点后三位。
  - **2026 官方参考预设**（用户可随时手改任意值）：
    - 首套公积金 5 年及以下 `2.10%`（`2100`）、5 年以上 `2.60%`（`2600`）
    - 二套公积金 5 年及以下 `2.525%`（`2525`）、5 年以上 `3.075%`（`3075`）
    - 5 年期以上 LPR 基准参考 `3.50%`（`3500`），商贷首套参考 `3.10%`（`3100`）、二套参考 `3.40%`（`3400`）
- **核心算法**：
  - 支持 **纯公积金贷 (`fund`) / 纯商贷 (`commercial`) / 组合贷 (`combo`)**，组合贷两条腿各自独立本金、利率、年限。
  - 支持 **等额本息 (`equal_installment`)** 与 **等额本金 (`equal_principal`)** 逐月精确推演与一键双方式对比（最后一期严格清零剩余本金，总本金分毫不差）。
  - 支持 **全家公积金月冲模拟**：汇总家庭成员每月双边缴存额与账户余额，逐月计算「公积金抵扣额」「银行卡自掏现金」「公积金余额变化」及「全额覆盖月数」。
  - 支持 **提前还本 / 公积金年冲模拟器**：同时计算并对比 **缩短年限 (`shorten_term`)**（精确算出新剩余 `X 年 Y 个月`、缩短 `A 年 B 个月`、省利息 `¥Z`）与 **降低月供 (`reduce_payment`)**（每月少还 `¥W`、省利息 `¥Z`）。

### 8.2 数据库无损迁移 (Schema v3 → v4)
- 现有 v3 账本启动时无损迁移至 v4，完整保留全部已有账单、通勤、食材库存与自增序列。
- 新增 5 张表：
  1. `provident_fund_accounts`：按家庭成员维护公积金账户（`member_id` UNIQUE、`balance_cents`、`monthly_contribution_cents`、`personal_contribution_cents`、`company_contribution_cents`、`note`、`updated_at`）。
  2. `provident_fund_records`：按月实缴/冲抵/提取/调整流水（`account_id`、`month`、`record_type` IN (`'contribution'`, `'mortgage_offset'`, `'prepayment_offset'`, `'withdraw'`, `'adjust'`)、`amount_cents`、`balance_after_cents`、`related_mortgage_id`、`note`、`created_at`），同账户同月仅允许一条 `contribution` 记录防止重复入账。
  3. `mortgage_plans`：统一管理 **买房测算方案 (`mode = 'plan'`)** 与 **在还房贷 (`mode = 'active' | 'paid_off'`)**（支持测算方案一键转为在还房贷），记录房屋总价、首付、公积金/商贷各自本金/利率/期数、还款方式、起贷月及是否动用公积金余额月冲。
  4. `mortgage_payments`：在还房贷月度还款登记（`mortgage_id`、`month` UNIQUE、`total_payment_cents`、`principal_cents`、`interest_cents`、`fund_offset_cents`、`cash_paid_cents`、`transaction_id` 可选关联账本流水、`note`、`created_at`）。
  5. `mortgage_prepayments`：已执行的提前还本 / 公积金年冲记录（`mortgage_id`、`month`、`loan_leg` IN (`'fund'`, `'commercial'`)、`amount_cents`、`strategy` IN (`'shorten_term'`, `'reduce_payment'`)、`funding_source` IN (`'provident_fund'`, `'cash'`)、`transaction_id` 可选关联、`note`、`created_at`）。
- 成员归档安全：若某成员存在公积金账户，删除成员时走归档保护。
- 备份与恢复升级为 `schemaVersion: 4`（仍严格剥离 API Key），恢复完全兼容 `v1 | v2 | v3 | v4`。

### 8.3 界面与账本 / AI 联动
- 左侧导航新增一级菜单 **「房贷与公积金」**，包含：
  1. **家庭公积金账户**：按成员维护余额与月缴额，一键登记当月实缴或修改某月实缴并自动更新余额，顶部汇总全家月缴总额与总余额。
  2. **买房测算与多方案对比（未买房）**：填总价 + 首付比例/金额自动倒推贷款额，支持组合贷与等额本息/等额本金对比、ECharts 本息与余额曲线、逐年/逐月还款计划表、多套方案保存并排对比，以及一键转为「在还房贷」。
  3. **在还房贷追踪（已买房）**：展示剩余本金、**剩余应还年限（X 年 Y 个月）**、已还本息、下月应还与公积金抵扣后自掏现金；支持按月还贷登记（扣减公积金余额，且可**自选勾选**是否将当月自掏现金同步记入账本 `住房 → 房贷`）；内置提前还本模拟器并支持落账生效。
  4. **家庭压力评估与 AI 购房/还贷顾问**：自动读取账本近期月均收支与结余，计算月供收入比与自掏现金占结余比；支持一键调用现有大模型结合账单、家庭画像与房贷方案给出购房承受力与提前还贷策略建议。
