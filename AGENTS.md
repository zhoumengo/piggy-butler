# AGENTS.md — 猪猪管家 (Piggy Butler) 工程协作规范

本项目由协调代理指挥 Codex 分里程碑实现。所有改动必须严格遵守 `SPEC.md` 及本文件约束。

## 核心工程红线
1. **严格遵守 `SPEC.md`**：不私自删减已确认功能，也不随意引入无关重型依赖。
2. **金额一律整数分 (`amount_cents`)**：数据库、IPC DTO 与计算层均使用整数分，严禁在统计聚合中使用浮点数累加。
3. **两级分类与类型一致性**：每笔流水/周期模板的 `subtag_id` 必须属于 `category_id`，且 `category.type === type`；数据库与服务层双重兜底校验。
4. **纯 WASM SQLite (`sql.js`) + 原子落盘**：禁止引入需要 `node-gyp` / Visual Studio Build Tools 的原生 C++ 模块（如 `better-sqlite3`）。所有落盘使用临时文件 + 重命名原子替换，启用 `PRAGMA foreign_keys = ON`。
5. **安全与隐私**：
   - Electron 窗口必须启用 `contextIsolation: true`、`nodeIntegration: false`。
   - API Key 使用 Electron `safeStorage` 加密存储，禁止向 Renderer 返回明文密钥，禁止将密钥写入备份文件或日志。
   - 渲染 AI Markdown 时禁止启用危险 HTML 注入。
6. **Windows 兼容**：
   - 所有文件路径使用 `path.join` / `path.resolve`，兼容中文路径。
   - CSV 导出必须带 UTF-8 BOM (`\uFEFF`) 并正确转义双引号/逗号/换行，确保 Windows Excel 双击直接打开无乱码。
   - PowerShell 环境若脚本策略受限，使用 `npm.cmd` 执行脚本。

## 目录结构约定
```text
piggy-butler/
├── SPEC.md
├── AGENTS.md
├── package.json
├── tsconfig.json
├── vite.config.ts
├── electron-builder.yml
├── src/
│   ├── shared/          # 前后端共享 TypeScript 类型、常量、格式化与校验工具
│   ├── main/            # Electron 主进程：db/ services/ ipc/ security/
│   ├── preload/         # contextBridge 最小白名单桥接
│   └── renderer/        # React + Tailwind + ECharts 前端应用
└── tests/               # Vitest 单元测试与集成测试
```

## 每里程碑完成标准
- `npm run typecheck` 通过（零 TypeScript 报错）
- `npm run test` 通过（包含本里程碑新增与历史累计回归测试）
- `npm run build` 通过（主进程 + preload + 渲染进程均可成功构建）
- 代码清晰模块化，严禁留下未实现占位符或硬编码假数据。
