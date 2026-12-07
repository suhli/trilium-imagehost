# Trilium ImageHost

[English](./README.md)

**Trilium ImageHost** 是一款面向 **TriliumNext** 的内嵌式通用图床管理工具。通过 Trilium Render Note 提供完整前端交互页面，通过 Backend Script 处理服务端签名、凭证、迁移与管理接口，无需修改 Trilium 本体，也不需要额外部署独立服务。

## 功能说明

- **Provider 插件化架构**：严格分层（UI / Application / Core / Providers / Infrastructure），公共层不包含特定图床硬编码，当前内置完整的 **Cloudinary** Provider。
- **统一的 Label 单一数据源实例配置（v0.2.0）**：取消特殊 Primary Instance，所有图床实例统一为 `Data/Instances/<实例名>` 下的独立笔记。**笔记标题即实例名称**，**Trilium 原生标签（`#hashtag`）为唯一配置数据源**（`#imageHostId`、`#provider`、`#cloud`、`#apiKey`、`#apiSecret`、`#folder`、`#credential`），删除标签不会回退到 JSON 旧配置。
- **账号身份保护与外部修改检测**：实例持久化绑定原始账号身份（如 `cloud`），手动篡改账号身份标签时自动拦截上传、去重与删图，防止跨账号混用历史或误删资源，同时允许同一账号正常轮换 API Key 和 API Secret。后端使用进程随机密钥 HMAC 指纹检测 Trilium 原生属性栏产生的外部修改，防止旧页面覆盖新配置，且绝不向前端暴露可猜测 Secret 的摘要。
- **应用内升级向导、备份与回滚**：导入新版 Release ZIP 后自动检测已有安装（兼容 v0.1.0 与 v0.1.1），在事务中备份旧 Runtime 与元数据、原地更新旧安装 Runtime（保留原 Dashboard Note ID 与 Data 子树）并自动迁移数据至 Schema v2，支持一键回滚。
- **手动版本检查**：在 **设置 → 版本信息与检查更新** 中通过 GitHub Releases API 检查最新稳定版（自动忽略草稿与预发布版本），展示更新日志与 Release ZIP 下载入口，网络失败不影响其他功能。
- **上传队列与失败恢复**：支持可配置并发数（默认 `3`）、进度、取消、临时失败指数退避重试；当图片已上传至 Cloudinary 但客户端未收到响应时，由 Cloudinary Provider 自动通过管理 API 校验 `public_id`、`bytes`、`mime` 并恢复结果与本地历史，避免重复上传或错误复用冲突资源。
- **多种上传输入与可选预处理**：支持拖拽文件/目录递归读取、`Ctrl/Cmd+V` 粘贴、文件与目录选择器、魔数格式识别（默认拦截 SVG）、可选压缩/最大边长/WebP/SHA-256 去重，并自动保护 GIF/AVIF/APNG/动态 WebP 动图。
- **图片库与用量**：支持网格/列表切换、预览与元数据、搜索/筛选/排序/分页、浏览远程图片、多格式批量复制（URL / Markdown / HTML / BBCode）、本地/远程删除区分确认，以及基于通用 `UsageMetric` 模型的按需用量展示。
- **原生体验**：Shadow DOM 样式隔离、明暗主题自适应、移动端适配、简体中文/英文双语界面。

## 支持的 Trilium 版本

| 项目 | 目标版本 |
| --- | --- |
| TriliumNext | **v0.108.0** |
| 数据库版本 | `242` |
| 同步协议版本 | `41` |
| ImageHost 数据 Schema | `v2`（自动兼容迁移 v0.1.0 / v0.1.1 的 `v1` 数据） |
| 支持客户端 | 桌面端及 Web 端（适配移动端浏览器） |

运行本插件需要启用 Trilium 后端脚本执行能力。

## 架构说明

```text
src/
├── core/            # 公共数据模型、ImageHostProvider 接口、Registry、Bridge、SemVer/Release 工具
├── application/     # 上传队列、图片魔数检测与预处理、上传编排、多格式链接生成
├── providers/
│   └── cloudinary/  # Cloudinary Provider（Schema 校验、XHR 直传与失败恢复、后端签名与管理接口）
├── infrastructure/  # Trilium 桥接、Label 单一数据源持久化、v1->v2 迁移、应用内升级引擎、凭证与指纹
├── frontend/        # Preact + Shadow DOM 前端界面（Upload / Gallery / Usage / Settings + 升级向导）
└── backend/         # 后端白名单动作分发器、事务写入与 GitHub Releases 检查
```

导入 Trilium 后的笔记树结构（`v0.2.0`，Schema `v2`）：

```text
ImageHost                    (#imageHostApp=trilium-imagehost #imageHostVersion=0.2.0 #imageHostRole=app)
├── Dashboard                （Render Note -> ~renderNote -> HTML，#imageHostRole=dashboard）
├── Runtime                  （#imageHostVersion=0.2.0 #imageHostRole=runtime）
│   └── HTML                 （code/html，#imageHostRole=html）
│       └── Frontend         （code/js 前端，#imageHostVersion=0.2.0 #imageHostRole=frontend）
│           └── ImageHostService（code/js 后端 -> ~imageHostData -> Data，#imageHostRole=backend）
└── Data                     （#imageHostApp=trilium-imagehost #imageHostRole=data #imageHostSchema=2）
    ├── Settings             （#imageHostRole=settings，仅存应用级偏好与默认实例）
    ├── Instances            （#imageHostRole=instances）
    │   ├── Cloudinary Personal  （#imageHostId=<UUID> #provider=cloudinary #cloud=... #apiKey=... #apiSecret=...）
    │   └── Cloudinary Backup    （#imageHostId=<UUID> #provider=cloudinary #cloud=... #apiKey=... #credential=BACKUP）
    └── History              （#imageHostRole=history，每条上传历史独立一条子数据笔记）
```

## 首次安装（ZIP 导入）

1. 从 GitHub Releases 下载 `trilium-imagehost-v0.2.0.zip`（可选校验 `trilium-imagehost-v0.2.0.zip.sha256`），或在本地运行 `pnpm package` 构建。
2. 在 TriliumNext v0.108.0 中右键点击目标父笔记（如 `root`），选择 **导入到笔记（Import into note）**。
3. 选择 `trilium-imagehost-v0.2.0.zip`，并**取消勾选 安全导入（Safe import）**，以确保前后端脚本与关系正确导入。
4. 启用后端脚本（见下节），随后打开 **ImageHost → Dashboard**。

## 后端脚本启用说明

出于安全考虑，TriliumNext v0.108.0 **默认关闭后端脚本执行**：

1. 在 TriliumNext（桌面端或 Web 端）中打开 **选项 → 安全（Options → Security）**，开启 **后端脚本执行（Backend scripting）**。
2. 无头服务端 / Docker 部署也可直接在数据目录 `TRILIUM_DATA_DIR/config.ini` 中配置：
   ```ini
   [Security]
   backendScriptingEnabled=true
   ```
3. 刷新或重新打开 **ImageHost → Dashboard**。

## Hashtag（`#标签`）实例配置方式

每个图床实例对应 **`ImageHost → Data → Instances`** 下的一条独立笔记：

- **笔记标题** = 实例名称（例如 `Cloudinary Personal`）。
- **笔记标签（Label）** = 唯一配置数据源：
  ```text
  #imageHostId=<UUID>
  #provider=cloudinary
  #cloud=你的CloudName
  #apiKey=你的APIKey
  #apiSecret=你的APISecret
  #folder=trilium/images
  ```
  - `#folder`、`#credential` 为可选；读取时兼容 `#cloudName`（别名）与 `#key`（别名）。
  - `Data/Settings` 仅保存应用级全局偏好（并发数、默认实例、压缩设置、链接格式、语言），不再混存图床配置。
- **与 UI 保持双向一致**：
  - 在插件 **设置** 页新增/编辑实例会直接创建或更新 `Data/Instances` 下的笔记标题与标签。
  - 在 Trilium 中手动在 `Data/Instances` 下新建笔记并填写 `#provider=cloudinary #cloud=... #apiKey=... #apiSecret=...`，重新加载后会自动补全 `#imageHostId` 并绑定账号身份。
  - 直接在 Trilium 属性栏删除某个标签会立即生效，不会回退读取 JSON 中的旧值。
  - **Clone 与复制注意**：Trilium 的 Clone 共享同一个 `noteId`，会自动去重视为同一实例；若手动复制笔记导致两条不同笔记拥有相同的 `#imageHostId`，应用会明确报错并阻断使用，修改其中一条的 `#imageHostId` 为新 UUID 即可恢复。
  - **账号身份保护**：手动修改已有实例的 `#cloud` 等身份字段会被拦截，禁止复用旧历史或误删旧账号资源，UI 会提示一键恢复原身份或新建实例；同账号轮换 `#apiKey` / `#apiSecret` 正常放行。
  - 单个实例配置无效时仅在该实例卡片上展示具体错误，不影响其他正常实例与页面使用。

## 凭证配置（`#apiSecret` 与环境变量回退）

凭证严格限定在**当前实例自身**范围内解析（已彻底移除跨笔记、跨实例回退）：

1. **优先读取当前实例笔记的 `#apiSecret=<密钥>` 标签**：
   - 可在 **设置 → 添加/编辑实例** 中通过密码框设置，也可直接在 Trilium 属性栏填写。
   - 编辑已有实例时支持三种操作：**保留**（留空）、**替换**（输入新值）以及勾选 **清除已保存的 `#apiSecret`**（删除该标签并允许回退到环境变量）。
   - 后端接口、前端 DOM、历史记录及异常日志均绝不返回 Secret 明文。
   - **安全提示**：普通 Trilium 标签会保存在 Trilium 数据库中，并参与**同步、备份及导出**。如果不希望 API Secret 进入同步笔记库，请清除或留空 `#apiSecret`，改用下方的环境变量方案。
2. **可选环境变量回退** `TRILIUM_IMAGEHOST_SECRET_<ALIAS>`（未配置 `#apiSecret` 且填写了 `#credential=<ALIAS>` 时生效）：
   - `<ALIAS>` 须满足 `^[A-Z][A-Z0-9_]{0,39}$`（如 `PERSONAL` → `TRILIUM_IMAGEHOST_SECRET_PERSONAL`）。
   - 桌面端与服务端拥有各自独立的后端运行环境，使用环境变量时需在两端分别配置。

### Docker 环境变量示例

```yaml
services:
  trilium:
    image: triliumnext/trilium:v0.108.0
    ports:
      - "8080:8080"
    volumes:
      - ./trilium-data:/home/node/trilium-data
    environment:
      - TRILIUM_IMAGEHOST_SECRET_PERSONAL=你的Cloudinary_API_Secret
```

### 桌面端环境变量示例

配置环境变量后需**完全退出并重启 Trilium 桌面端**：

- **Windows（PowerShell）**：
  ```powershell
  [Environment]::SetEnvironmentVariable("TRILIUM_IMAGEHOST_SECRET_PERSONAL", "你的Cloudinary_API_Secret", "User")
  ```
- **macOS**：`launchctl setenv TRILIUM_IMAGEHOST_SECRET_PERSONAL "你的Cloudinary_API_Secret"`
- **Linux**：在 `~/.profile` 或 `~/.config/environment.d/trilium-imagehost.conf` 中导出。

## 从 v0.1.0 / v0.1.1 升级（应用内升级向导）

v0.2.0 起内置应用内升级向导，**无需再手动修改 Relation 或移动 Data 笔记**。同一个 Release ZIP 同时支持首次安装与升级：

1. 下载新版 `trilium-imagehost-v0.2.0.zip`（也可以在 **设置 → 版本信息与检查更新** 中点击检查更新直接跳转下载）。
2. 在 Trilium 中导入新版 ZIP（取消勾选 **安全导入**），Trilium 会在笔记树中生成一棵临时的新版 `ImageHost` 子树。
3. 打开新版 **Dashboard**，插件会自动识别已有旧版安装（v0.1.0 / v0.1.1），提示打开 **设置 → 应用升级向导**。
4. 在升级向导中选择需要升级的旧安装，确认版本号与 Schema 迁移信息（`v1 → v2`），确认当前无进行中的上传任务后点击 **执行原地升级**。
5. 升级向导会在单一事务内完成：
   - 在旧安装下创建升级备份（旧版 `HTML`/`Frontend`/`ImageHostService` 以不可执行的 `text/plain` 备份保存，备份清单不复制明文 Secret）。
   - 自动迁移所有旧版数据源（v0.1.0 JSON 实例、`Data/Settings` 标签、`ImageHost` 根笔记标签及 JSON+标签混合笔记）为 `Data/Instances` 下的统一 Label 实例笔记，完整保留原 UUID、默认实例、归档状态、上传历史、去重记录与偏好；多来源账号冲突时隔离迁移绝不混用凭证。
   - 原地更新旧安装的 Runtime 脚本并打上 v0.2.0 稳定标识，保留原 `Dashboard` 笔记 ID 与 `Data` 子树。
   - 自动校验脚本内容、笔记关系与 Schema v2 可读性。
6. 升级完成后，**重新打开原有安装的 Dashboard 笔记** 即可使用 v0.2.0。
7. 确认升级无误后，可在升级完成卡片中点击 **清理当前临时导入的新版子树**（需用户二次确认；不会删除已升级的旧安装和任何备份）。

### 备份与回滚

- 每次升级前都会在目标安装下自动保留 `Upgrade Backup (...)` 备份笔记，且升级不会自动删除旧备份。
- 如需回退，打开 **设置 → 应用升级向导 → 升级备份与回滚** 并点击 **回滚**。回滚会在事务内恢复旧版 Runtime 脚本、将迁移走的 `#apiSecret` 原路迁回原笔记、恢复旧版 Settings 与实例快照，并将 `#imageHostSchema` 恢复为 `1`，避免旧版代码读取不兼容的新 Schema。
- 升级向导默认禁止自动降级。

## 本地开发及构建

环境要求：Node.js LTS（`>=22.12`）与 `pnpm`。

```bash
pnpm install        # 安装依赖
pnpm dev            # 本地 UI 调试 http://127.0.0.1:4173（使用 Mock Bridge 与 Mock Provider）
pnpm typecheck      # TypeScript 严格类型检查
pnpm test           # 运行核心单元测试（迁移、Label、身份保护、升级回滚、上传恢复、SemVer）
pnpm build          # 构建自包含的 dist/frontend.js 与 dist/backend.js
pnpm package        # 生成 release/trilium-imagehost-v<version>.zip 与 .sha256
pnpm verify         # 校验 ZIP 元数据、应用/Schema 标识、关系、哈希值及无凭证泄露
```

## 发布新版本

1. 更新 `package.json` 中的 `"version"`（例如 `0.2.1`）。
2. 提交变更并推送对应 Git Tag：
   ```bash
   git tag v0.2.1
   git push origin main v0.2.1
   ```
3. GitHub Actions 的 `Release` 工作流会执行完整 CI 校验、核对 Tag 与 `package.json`/`HEAD` 一致性并发布 GitHub Release（附带 ZIP 与 `.sha256`）。

## 新增 Provider 开发指南

本项目采用静态 Provider Registry：

1. 定义 `Definition`（含 `id`、`name`、`capabilities`、`fields` Schema — 支持 `optional`、`identity`、`secret`、`aliases` — 及 `validate`）。
2. 实现前端 `ImageHostProvider` 与后端处理方法（`credential`、`test`、`sign`、`recover`、`verify`、`list`、`remove`、`usage`）。
3. 在 `src/frontend/entry.ts` 与 `src/backend/service.ts` 注册即可。

上传失败恢复逻辑（如断网后向管理 API 查证远程资产）应封装在具体 Provider 内，公共上传队列保持与具体图床解耦。

## 已知限制

- **v0.2.0 仅内置 Cloudinary**：暂未内置其他图床，可按上述指南扩展。
- **仅支持手动检查更新与下载**：版本检查通过 GitHub Releases API 按需查询并提供下载链接，不会自动下载或执行远程代码。
- **普通 Label 会参与同步与备份**：通过 `#apiSecret` 保存的密钥会随 Trilium 数据库同步、备份与导出；如需彻底隔离密钥，请改用环境变量 `TRILIUM_IMAGEHOST_SECRET_<ALIAS>`。
- **前端 SHA-256 去重依赖安全上下文**：仅在 HTTPS、`localhost` 或 Trilium 桌面端（`trilium-app://`）可用。
- **默认禁止 SVG 上传**：避免潜在主动脚本风险。
