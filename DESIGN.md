# dsh-skill-station 设计文档

DSH Web GUI 的技能中枢：把「发现技能 → 导入技能 → 管理技能 → 安装技能」做成一个可视化闭环。侧边栏一键直达，统一管理全局与项目技能，可从其他 Agent 的技能库导入，也可从公开技能市场或部署方自带的企业 Skill Hub 安装。

状态：v0.5.0 源码实现完成（含 0.3.2 的技能市场 v2、DSH 0.3.0-rc.2 与 0.4.0-rc.1 适配）。构建、单元测试（14 文件 / 127 个用例）、bundle 形态校验、构建产物冒烟测试通过；Host API 在隔离 HOME 的真实网络端到端测试中 22/22 用例通过；0.4.0-rc.1 隔离 profile 实测 bundle active、workspace v3 目录读取正确、带 cookie 的 API 200、浏览器 console 0 error。npm 上已发布 0.2.1，0.5.0 待发布。

## 1. 定位与边界

**做什么**：

- 侧边栏底部入口 + 设置页完整面板（同一组件两处挂载）。
- 只读扫描外部 Agent 技能目录，用户勾选后一键复制导入。
- 全局（`$DSH_HOME/skills`、`~/.agents/skills`）与项目（`<workspace>/.dsh/skills`、`<workspace>/.agents/skills`）技能分组浏览、启停、编辑、诊断、导出、场景标签、回收站。
- 拖拽文件夹 / 选择文件夹 / ZIP / 本地绝对路径安装。
- 对接技能市场：默认公共 skills.sh；可切换注册表、静态目录或部署方 Skill Hub。

**不做什么**（明确排除，避免与宿主及其他插件重复）：

- 不实现技能发现：文件落盘后由宿主 `dsh-skill-filesystem` provider 的 watcher 自动发现并注册，本插件只负责把文件放到正确位置。
- 不做技能内容的 AI 生成或自动进化。
- 不做市场内容审核，也不托管技能内容：市场只提供「列表 / 详情 / 下载」，安装落盘仍走本地安装管线。
- 不把任何凭据、上游响应体或归档内容交给渲染进程。

**设计动机（0.1.0 保持至今）**：

Claude Code、Codex CLI、Cursor、Gemini CLI 与 DSH 都使用同一种 Agent Skills 格式（`<name>/SKILL.md` 加可选资源），但目录分散在各自家目录；手工复制时最容易犯的错是 frontmatter 不合法，而宿主加载器会静默忽略这类技能，用户只看到「技能没生效」。因此技能站把「扫描 → 校验 → 暂存 → 原子落盘 → 诊断」做成一条可回滚的管线，并把这些状态可视化。

## 2. 命名与发布

| 项 | 值 |
| --- | --- |
| npm 包名 | `dsh-skill-station` |
| 插件 id / Client Loader id | `dsh-skill-station` |
| 仓库 | `github.com/WilShi/dsh-skill-station` |
| License | MIT |
| Node.js | `^22.19.0 || ^24.0.0` |
| 宿主 peer | `@deepseek-ai/cordis ^4.0.5` |
| 客户端 shell | `@deepseek-ai/dsh-client-* 0.2.1-rc.5`（0.3.0-rc.2、0.4.0-rc.1 兼容；同一批 slot / locale API） |
| DSH 兼容范围 | `engines.dsh: >=0.2.1-rc.5 <0.5.0-0`（0.4.0-rc.1 最新实测，0.3.0-rc.2 与 0.2.2-rc.5 兼容） |

包同时以两种形态发布：npm tarball 与 GitHub 仓库源码。`package.json` 里 `dsh.bundle.patch` 指向 `cordis.patch.yml`，`dsh.client` 声明 web 平台与注入的客户端包，`exports` 暴露服务端入口、客户端 bundle 和 patch 文件。

## 3. 宿主事实（设计依据，均已在源码中验证）

### 3.1 技能注册表 `ctx.skills`

provider 制分层注册表，rank 去重，`skills/change` 事件通知目录失效。技能格式为目录 bundle（`<name>/SKILL.md`）或扁平 `<name>.md`，YAML frontmatter 必须含 kebab-case 的 `name` 与 `description`，可选 `when-to-use`、`disable-model-invocation`、`user-invocable`、`metadata`。宿主加载器使用严格 YAML，并拒绝旧式 camelCase 调用键。

### 3.2 技能根目录（skill-filesystem provider）

| 根 | source | rank | 可写 | 技能站用途 |
| --- | --- | --- | --- | --- |
| `<projectRoot>/.dsh/skills` | project-dsh | 100 | ✅ | 项目技能默认导入目标 |
| `<projectRoot>/.agents/skills` | project-agents | 200 | ✅ | 项目共享根 |
| config `customSkillDirs` | custom | 300 | — | 不在技能站管理范围 |
| `$DSH_HOME/skills`（默认 `~/.dsh/skills`） | user-dsh | 400 | ✅ | 全局技能默认导入目标 |
| `~/.agents/skills` | user-agents | 500 | ✅ | 用户共享根 |
| `$DSH_BUNDLED_SKILL_DIR` | bundled | 600 | ❌ | 只读展示 |

关键性质：文件落盘后 watcher 自动触发 `skills/change`，**导入或安装后无需重启 DSH**。技能站只管理上表中四个可写根；bundled 技能通过 `ctx.skills.list()` 只读展示。

### 3.3 外部 Agent 技能目录（默认扫描目标，可配置）

| Agent | 用户级目录 | 项目级目录 |
| --- | --- | --- |
| Claude Code | `~/.claude/skills/` | `<project>/.claude/skills/` |
| Codex CLI | `~/.codex/skills/` | `<project>/.codex/skills/` |
| Cursor | `~/.cursor/skills/` | `<project>/.cursor/skills/` |
| Gemini CLI | `~/.gemini/antigravity/skills/`、`~/.gemini/skills/` | `<project>/.gemini/skills/` |

扫描永远只读：`POST /scan` 只读取并解析 frontmatter，不写任何来源目录。

### 3.4 插件机制

- **服务端**：Cordis 函数插件，`name` / `inject: ['webServer']` / `apply`；HTTP 路由经 `ctx.webServer.register({ kind: 'prefix', path: '/skill-station/api', handler })` 注册，注册包在 `ctx.effect()` 里，随插件生命周期卸载。
- **客户端**：打包为 `window.__ModuleLoader__.load({ id, factory })` 的浏览器 bundle，`factory` 是 CommonJS 闭包，`require('react')` 由宿主模块表提供；`inject = ['slots', 'locale']`，经 `ctx.slots.inject(slot, () => ctx.slots.register(...))` 挂载 UI。
- **package.json**：`dsh.client = { platform: 'web', inject: [...] }`、`dsh.bundle.patch` 指向 `cordis.patch.yml`、`exports` 暴露 `.`（服务端）、`./client`（客户端 bundle）。

### 3.5 UI 挂载点

- `sidebar.footer.action`（owner props `{ wide: boolean }`）：侧边栏底部按钮，点击开关插件自绘的抽屉面板。
- `settings.section`：设置页分区，内嵌同一根组件。

两处复用 `StationApp`，状态和后端调用完全一致。

## 4. 架构总览

```text
Browser（React bundle）                        Host（Cordis 插件）
┌────────────────────────────┐   same-origin   ┌──────────────────────────────┐
│ sidebar.footer.action      │ ───────────────► │ /skill-station/api          │
│ settings.section           │   JSON only      │  ├─ roots / skills / scan   │
│ Library / Market / Import  │ ◄─────────────── │  ├─ install pipeline        │
│ Install / Trash / Editor   │                  │  ├─ diagnose / export       │
└────────────────────────────┘                  │  └─ market clients ──────┐  │
                                                └──────────┬───────────────┼──┘
                                                           │ fs            │ HTTPS
                                          ~/.dsh/skills、~/.agents/skills、  skills.sh /
                                          <ws>/.dsh|.agents/skills、          clawhub.ai /
                                          ~/.dsh/skill-station/{trash,scenes} catalog / Skill Hub
```

- **Host** 持有全部状态：文件系统、网络、令牌、并发控制。它不信任渲染进程传来的任何路径，所有写入都重新校验包含关系。
- **Client** 只拿渲染安全的 JSON：技能元数据、目录记录、市场状态。它不接收归档字节、上游响应体、Skill Hub 令牌或技能根之外的路径。
- 没有数据库、没有后台任务、没有常驻缓存服务；能力边界完全由「本地文件 + 一次请求生命周期」决定。

## 5. Provider 抽象与市场模式

### 5.1 两类 provider

| `market.provider` | 用途 | 凭据 |
| --- | --- | --- |
| `external`（默认） | 公共技能市场，开箱即用 | 无 |
| `htsc` | 部署方自带的企业 Skill Hub | 部署方提供 baseUrl / token / 身份 |

两者对上层暴露同一组方法：`searchSkills`、`getSkillDetail`、`downloadSkill`。安装管线、冲突策略、来源记录和 UI 完全共用；差异只存在于 Host 侧客户端。

### 5.2 `external` 的三种模式

| `market.mode` | 后端 | 发现 | 下载 | 身份 |
| --- | --- | --- | --- | --- |
| `skills-sh`（默认） | skills.sh | sitemap 分片（`/sitemap.xml` → `/sitemap-skills-N.xml`）或 `/api/search` | `codeload.github.com/{owner}/{repo}/zip/HEAD` | `owner--repo--skillId` |
| `registry` | clawhub.ai | `/api/v1/skills` 游标目录或 `/api/v1/search` | `/api/v1/download` ZIP | `owner--slug` |
| `catalog` | 静态 JSON（默认 `awesome-dsh-plugin.com/plugins.json`） | 单个目录文档 | GitHub / npm / 直链归档 | 目录条目 id |

skills.sh 没有「列出全部技能」的 JSON，因此发现走它公开的 sitemap：首次浏览解析 `/sitemap.xml` 索引的分片，最多保留 40,000 条，按 `catalogCacheTtlMs`（默认 10 分钟）缓存；关键词搜索走公开的 `/api/search?q=`；不抓取页面 HTML。

### 5.3 身份与本地名

市场身份必须能唯一标识一个技能：

- skills.sh：`owner--repo--skillId`，因为 skillId 只在单个仓库内唯一。
- registry：`owner--slug`。
- 企业 Skill Hub：部署方的技能名。

DSH 要求 `SKILL.md` 的 name 是 kebab-case，因此安装时把身份投影到合法名称：`anthropics--skills--pdf` → `anthropics-skills-pdf`；投影失败时才退化为带 10 位摘要后缀的名称。归档内的根 `SKILL.md` 会同步改写 name。

### 5.4 网络策略

- 目录 / 搜索请求：默认 15 s 超时、3 次重试、32 MiB 响应上限、按 TTL 缓存。
- 归档请求：默认 60 s 超时、64 MiB 上限。
- 失败映射为稳定错误码（`RATE_LIMITED`、`UPSTREAM_TIMEOUT`、`NOT_FOUND` 等），再转成 HTTP 状态码；错误文案经过脱敏，不包含令牌或内部地址。
- 市场请求强制同源校验，跨源请求在进入任何逻辑前返回 403。

## 6. 安装管线

### 6.1 入口

`POST /import`（外部来源目录）、`POST /upload`（浏览器文件集）、`POST /upload-zip`（上传 ZIP）、`POST /market/install`（市场下载）。四者最终都收敛到 `importItems` / `installUpload`。

### 6.2 步骤

1. **校验**：解析 `SKILL.md`，要求合法 kebab-case name 与非空 description；先尝试修复真实世界常见的 frontmatter 损坏（例如 description 里未加引号的冒号），再交给严格的宿主加载器。
2. **冲突策略**：`skip` / `rename` / `replace`。改名会同步改写 frontmatter name，避免副本遮蔽原技能；替换先把旧技能移入回收站。
3. **暂存**：在目标根内创建隐藏目录 `.staging-<uuid>`，逐项检查路径包含、单文件大小（64 MiB）和总大小（256 MiB）；复制时跳过 symlink。
4. **复核**：重新读取暂存区 `SKILL.md`，元数据不合法就中止，目标位置不变。
5. **提交**：一次原子 `rename` 把暂存目录移到目标路径。
6. **回滚**：提交前若已把旧技能移入回收站，后续失败会恢复回收站条目并清理暂存目录；恢复失败会在错误信息中明确说明。

外部来源复制（`copyTree`）是磁盘到磁盘的流式复制，不设传输大小上限；大小上限只约束浏览器上传与市场下载，因为那两条路径需要把内容读进内存。

### 6.3 归档规范化

市场后端返回的归档形态不一（GitHub 仓库 ZIP、注册表 ZIP、npm tarball、直链归档），Host 统一重建：

1. 解码 ZIP 或 gzip 压缩 tar，丢弃非法路径（绝对路径、`..`、控制字符、Windows 设备名）。
2. 去掉唯一顶层文件夹，定位技能目录：`skills/<skillId>/SKILL.md`、`<skillId>/SKILL.md`，最后才回退到最浅的 `SKILL.md`。skills.sh 模式启用身份强校验：找不到与 skillId 匹配的目录时返回 `NOT_FOUND`，不会把一个无关技能改名后安装。
3. 只保留技能根下文件，重新打包为以技能目录为根的 ZIP；根 `SKILL.md` 的 frontmatter name 改写成市场身份；上游自带的旧来源记录会被剔除。
4. 规模上限：5,000 个条目、单文件 32 MiB、总计 64 MiB。
5. 计算重建后 ZIP 的 SHA-256，随安装写进来源记录。

### 6.4 来源记录与替换保护

每个市场技能安装后写入 `.dsh-skillhub.json`：

```json
{
  "schemaVersion": 1,
  "provider": "external-market",
  "skillName": "anthropics--skills--pdf",
  "version": "latest",
  "sha256": "<重建归档的 SHA-256>",
  "installedAt": "2026-11-04T08:51:17.238Z"
}
```

替换已安装的市场技能时，必须存在匹配的来源记录（同 provider、同 skillName）；本地手工技能或来自其他 provider 的技能不会被覆盖。下载安装不支持改名，因为改名后的副本不再对应市场身份，接口返回 409。

## 7. HTTP API

前缀 `/skill-station/api`，全部 JSON。GET 只读；POST 是变更类请求，需同源且声明 `application/json`。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/roots` | 工作区列表 + 外部来源清单 |
| GET | `/skills?workspace=` | 按根分组的磁盘技能 + 宿主注册表视图 |
| GET | `/skill?root=&name=` | 详情：frontmatter、正文、文件树 |
| GET | `/file?root=&name=&path=` | 技能内文本文件（512 KiB 截断） |
| GET | `/export?root=&name=` | 技能 ZIP 下载 |
| GET | `/diagnose?workspace=` | 会被宿主忽略的技能与原因 |
| GET | `/scenes` | 场景标签归属 |
| GET | `/trash` | 回收站条目 |
| GET | `/market/status` | 市场 provider 与配置状态 |
| GET | `/market/skills?keyword=&page=&pageSize=` | 市场目录 / 关键词搜索 |
| POST | `/scan` | 扫描外部 Agent 目录 |
| POST | `/import` | `{ items: [{ sourcePath, rename? }], targetRoot, conflict }` |
| POST | `/upload` | `{ files: [{ path, contentBase64 }], targetRoot, conflict }` |
| POST | `/upload-zip` | `{ zipBase64, targetRoot, conflict }` |
| POST | `/market/install` | `{ skillName, version, targetRoot, conflict }` |
| POST | `/toggle` | `{ rootId, name, modelInvocable? / userInvocable? }` |
| POST | `/delete` | `{ rootId, name }` |
| POST | `/trash-restore` | `{ id }` |
| POST | `/trash-empty` | 清空回收站 |
| POST | `/scenes/assign`、`/scenes/unassign` | `{ scene, rootId, name }` |
| POST | `/save-file` | `{ rootId, name, path, content }`，2 MiB 上限 |
| POST | `/repair` | `{ rootId, name }` |
| POST | `/scaffold` | `{ targetRoot, name, description, body? }` |

## 8. 安全边界

- **同源**：所有 POST 与所有 `/market/*` 请求校验 `Origin`；无 Origin 视为非浏览器调用（允许），有 Origin 时必须与请求 Host 一致。Fetch Metadata 也纳入判断。
- **JSON content-type**：POST 未声明 `application/json` 直接 415，挡住简单跨站表单。
- **路径包含**：`assertContained` 对每个写入目标做规范化包含检查；上传相对路径拒绝绝对路径、`..`、反斜杠、控制字符、Windows 设备名；`/file` 与 `/save-file` 也限制在技能目录内。
- **symlink**：复制、导出、ZIP 解码都不跟随符号链接；ZIP 中以 symlink 模式存储的条目直接拒绝；技能根本身必须是真实目录。
- **规模**：请求体默认 64 MiB；浏览器 ZIP 解压上限 10,000 条目 / 单文件 64 MiB / 总计 256 MiB；安装文件单文件 64 MiB / 总计 256 MiB；市场归档 5,000 条目 / 单文件 32 MiB / 总计 64 MiB；文件查看 512 KiB；就地编辑 2 MiB。
- **凭据**：Skill Hub 令牌只从 Host 配置或环境读取，不下发渲染进程；客户端 bundle 中不含任何令牌；配置项标记为 secret。
- **身份校验**：市场归档必须真的发布请求的技能身份；来源记录在替换时校验。
- **诚实边界**：公共市场对所有人开放，上游只有自动审核。SHA-256 是本地完整性记录，不是签名；第三方技能是可控执行指令，用户必须在启用前审阅。

## 9. 持久化与状态

| 状态 | 位置 | 说明 |
| --- | --- | --- |
| 已安装技能 | 四个可写根目录 | 文件系统即数据库，宿主 watcher 负责发现 |
| 回收站 | `~/.dsh/skill-station/trash/<id>/` | 目录包裹 payload + `.station-trash.json` 清单，支持恢复与清空 |
| 场景标签 | `~/.dsh/skill-station/scenes.json` | 原子写入（tmp + rename），键为场景名，值为 `<rootId>::<name>` |
| 来源记录 | 技能目录内 `.dsh-skillhub.json` | provider、身份、版本、归档 SHA-256、安装时间 |

所有状态都由文件承载，可随用户目录备份迁移；插件自身不维护数据库或后台进程。

## 10. 包结构与构建

```text
dsh-skill-station/
├── package.json            # dsh.bundle.patch + dsh.client + exports ./client
├── cordis.patch.yml        # - insert: { id: dsh-skill-station, name: dsh-skill-station }
├── src/
│   ├── index.ts            # Host 插件：name/inject/Config/apply，注册前缀路由
│   ├── api.ts              # 路由分发、请求校验、安装编排
│   ├── external-market.ts  # skills.sh / registry / catalog 客户端与归档规范化
│   ├── skillhub.ts         # 企业 Skill Hub 客户端（Host-only 令牌）
│   ├── roots.ts            # 可写根解析、路径包含、磁盘枚举
│   ├── scanner.ts          # 外部 Agent 目录扫描（只读）
│   ├── importer.ts         # 冲突策略、暂存安装、回滚
│   ├── zip.ts              # 上传 ZIP 解码与上限
│   ├── frontmatter.ts      # YAML frontmatter 解析、修复、开关、改名
│   ├── diagnose.ts         # 按宿主加载器规则诊断
│   ├── export.ts           # ZIP 导出
│   ├── trash.ts            # 回收站
│   ├── scenes.ts           # 场景标签
│   └── client/             # entry / App / MarketTab / api / locales / styles
├── scripts/
│   ├── build-client.mjs    # esbuild → ModuleLoader 包装
│   ├── verify-client.mjs   # bundle 形态与 factory 沙箱试跑
│   └── smoke.mjs           # 构建产物冒烟
├── tests/                  # vitest 规格
└── docs/screenshots/       # market.png / install.png / library.png
```

构建链路：`tsc -p tsconfig.build.json` 产出 Host `lib/`；`esbuild` 把 `src/client/entry.tsx` 打成 CJS，再用 `window.__ModuleLoader__.load({ id, factory })` 包装成 `lib/client.js`；`verify-client.mjs` 校验 banner、插件 id、external 列表、无 ESM 语句，并在 vm 沙箱里试跑 factory。仓库不提交 lockfile，CI 用 `npm install`。

## 11. 测试策略

| 层级 | 内容 | 入口 |
| --- | --- | --- |
| 单元 / 组合 | scanner、importer、frontmatter、roots、trash、scenes、zip、export、external-market | `npm test`（vitest） |
| Bundle 形态 | banner、id、externals、沙箱 factory | `npm run build` 内自动执行 |
| 构建产物冒烟 | 起临时 HTTP 服务，逐项调用 roots/scan/import/upload/toggle/delete/trash/scaffold/diagnose/repair/export/save-file/scenes，含路径逃逸与非法 ZIP 反向用例 | `npm run smoke` |
| 真实网络 E2E | 隔离 HOME 的独立 harness 驱动 Host API：真实 skills.sh 搜索、真实 GitHub 归档下载安装、来源校验、生命周期、反向用例 | 发布前人工执行 |

0.2.1 的 E2E 结果为 22/22 用例通过、70 条断言通过；真实安装了 `anthropics/skills` 的 `pdf` 技能（13 个文件落盘，含来源记录），并对上游归档做了逐文件校验。

## 12. 已知限制与后续

- 公共市场不提供签名；来源记录里的 SHA-256 只用于本地完整性检查。
- 下载安装不支持改名；替换只允许同 provider、同身份的已安装技能。
- 浏览器上传受 JSON 请求体限制；超大目录请用本地路径安装。
- 企业 Skill Hub 必须由部署方提供 baseUrl / token / 身份；没有配置时市场显示不可用，本地功能不受影响。
- 市场后端是第三方服务，接口和限流可能变化；目录缓存 10 分钟，`429` 作为错误返回。
- skills.sh 的「浏览全部」依赖 sitemap，单次加载上限 40,000 条；没有做页面 HTML 抓取。
- 可考虑的后续：市场下载的精确版本固定与校验和对比、上游签名接入、批量安装的并发控制。

## 13. 已决议事项（原开放问题）

| 问题 | 决议 |
| --- | --- |
| 插件名 | `dsh-skill-station`，npm 已确认并发布 0.1.0 |
| 代码位置 | 独立仓库 `github.com/WilShi/dsh-skill-station`，不混入 DSH checkout |
| 协议 | MIT |
| 市场范围 | v0.1 只做本地管理与导入；v0.2 起加入公开市场，并把企业 Skill Hub 保留为可选 provider |
| 发布渠道 | npm + GitHub；上架 awesome-dsh-plugin 的条目见 `docs/awesome-dsh-plugin-entry.yml` |

部署方仍需自行决定企业 Skill Hub 的接入参数（baseUrl、令牌、环境与身份注入方式），这些不属于本仓库的默认值。

---

更偏使用说明的内容见 [README.md](README.md) 与 [README.zh.md](README.zh.md)；市场 provider 的端点细节见 [MARKET.md](MARKET.md)。
