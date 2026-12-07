# Trilium ImageHost

[English](./README.md)

**Trilium ImageHost** 是一款面向 **TriliumNext** 的内嵌式通用图床管理工具。通过 Trilium Render Note 提供完整前端交互界面，通过 Backend Script 处理需要服务端参与的签名、凭证与管理逻辑，无需修改 Trilium 本体，也不需要额外部署独立服务。

## 功能说明

- **Provider 插件化架构**：严格分层（UI / Application / Core / Providers / Infrastructure），公共业务逻辑与界面不包含特定图床硬编码。第一期内置完整的 **Cloudinary** Provider。
- **多实例管理**：区分 Provider 类型与 Provider Instance，支持创建、编辑、切换默认上传实例及归档（如区分个人账号与备用账号）。归档实例会保留既有历史记录的关联与远程删除所需凭证映射，不会静默丢失。
- **多种上传输入方式**：
  - 拖拽单张/多张图片，或拖拽整个文件夹递归扫描图片（自动忽略非图片文件）。
  - `Ctrl+V` / `Command+V` 粘贴剪贴板图片及截图。
  - 文件多选器与目录选择器（不支持 `webkitdirectory` 时自动降级为文件多选）。
  - 支持 PNG、JPEG、WebP、GIF、AVIF、BMP（基于文件魔数检测内容，默认禁止可能包含主动脚本的 SVG）。
- **上传队列**：支持可配置并发数（默认 `3`）、单文件及总体进度、任务取消、对网络错误/限流/5xx 等临时失败的有限次指数退避重试（认证失败/配置错误不盲目重试）、单项/批量重试失败项、清除已完成项，以及批次结束后统一自动复制（避免多任务竞争剪贴板）。
- **可选图片预处理**：默认上传原图，不主动降质；可选开启上传前预览、图片压缩、最大边长限制、WebP 转换、质量调节以及基于 `实例 + 预处理配方 + SHA-256` 的内容去重。Canvas 转换会自动跳过 GIF、AVIF、APNG 和动画 WebP，避免破坏动图。
- **图片库（Gallery）与链接复制**：支持网格/列表视图切换、弹窗预览及完整元数据查看、文件名搜索、按实例筛选、时间排序、分页、浏览远程图片、单选/全选本页、批量复制（默认直链 **URL**，另支持 **Markdown**、**HTML**、**BBCode**）。删除时明确区分「仅删除本地历史」与「同时删除远程图片及历史」（需二次确认，远程删除失败时保留本地记录并提示错误）。
- **通用用量展示（Usage）**：基于 `UsageMetric` 通用模型按需查询并动态渲染用量卡片、进度条和剩余额度（公共层不硬编码计费单位），用量接口异常不影响正常上传。
- **原生体验与隔离**：使用 Shadow DOM 隔离样式，自动适配 Trilium 明暗主题与移动端布局，内置简体中文与英文双语界面（默认跟随页面/浏览器语言，可在设置中手动切换）。
- **灵活的标签与凭证配置**：支持在 `Data/Settings`（或 `ImageHost` 根笔记）上通过 Trilium 标签（`#provider`、`#cloud`、`#apiKey`、`#apiSecret`、`#folder`、`#credential`）集中配置并与 Settings 界面双向同步；优先读取 `#apiSecret` 标签，未设置时兼容 `TRILIUM_IMAGEHOST_SECRET_<ALIAS>` 环境变量回退。后端不会把 Secret 明文返回给前端页面或写入历史记录。

## 支持的 Trilium 版本

| 项目 | 目标版本 |
| --- | --- |
| TriliumNext | **v0.108.0** |
| 数据库版本 | `242` |
| 同步协议版本 | `41` |
| 支持客户端 | 桌面客户端及 Web 客户端（适配移动端浏览器） |

运行本插件需要目标 Trilium 实例启用后端脚本执行能力。

## 架构说明

```text
src/
├── core/            # 公共数据模型、ImageHostProvider 接口、Registry、前后端桥接契约
├── application/     # 上传队列、图片魔数检测与预处理、上传编排、多格式链接生成
├── providers/
│   └── cloudinary/  # Cloudinary Provider（配置 Schema/校验、浏览器直传客户端、后端签名与管理接口）
├── infrastructure/  # Trilium API 封装、分片笔记持久化、环境变量 CredentialStore
├── frontend/        # 基于 Preact + Shadow DOM 的前端界面（Upload / Gallery / Usage / Settings）
└── backend/         # 后端白名单动作分发器与事务写入
```

导入 Trilium 后的笔记树将运行代码与用户数据分离：

```text
ImageHost
├── Dashboard          （Render Note，通过 ~renderNote 关联 HTML）
├── Runtime
│   └── HTML           （code/html 宿主容器）
│       └── Frontend   （code/js 前端自包含脚本）
│           └── ImageHostService（code/js 后端自包含脚本，通过 ~imageHostData 关联 Data）
└── Data               （#imageHostSchema=1）
    ├── Settings       （#imageHostRole=settings，偏好设置 JSON）
    ├── Instances      （#imageHostRole=instances，每个图床实例单独存为一条子数据笔记）
    └── History        （#imageHostRole=history，每条上传历史单独存为一条子数据笔记）
```

- **后端签名 + 浏览器直传**：上传 Cloudinary 时，仅由 Trilium 后端校验参数并生成签名，图片二进制由浏览器直接通过 `XMLHttpRequest` 上传至 Cloudinary，不经 Trilium 服务端中转，也不写入 Trilium 附件。
- **分片持久化与并发保护**：实例与历史元数据均独立存储为子数据笔记（只存元数据，不存图片二进制），配合标签索引、`revision` 乐观锁及 `api.transactional(...)` 同步事务，避免单 JSON 笔记无限膨胀和并发覆盖。

## ZIP 下载及安装方法

1. 从 GitHub Releases 下载 `trilium-imagehost-v0.1.0.zip`（可选下载对应的 `.sha256` 文件校验完整性），或在本地运行 `pnpm package` 生成。
2. 在 TriliumNext v0.108.0 中，右键点击目标父笔记（例如根笔记 `root`），选择 **导入到笔记（Import into note）**。
3. 选择 `trilium-imagehost-v0.1.0.zip`。
4. **重要**：取消勾选 **安全导入（Safe import）**，以确保前后端脚本及 `~renderNote`、`~imageHostData` 关系正常导入。
5. 点击打开 **ImageHost → Dashboard** 即可使用。

## 后端脚本启用说明

出于安全考虑，TriliumNext v0.108.0 **默认关闭后端脚本执行**。本插件依赖后端脚本运行 `ImageHostService`，用于读取环境变量凭证、生成上传签名、调用远程管理 API 以及持久化数据笔记：

1. 在 TriliumNext（桌面端或 Web 端）中打开 **选项 → 安全（Options → Security）**。
2. 开启 **后端脚本执行（Backend scripting）**（如果你先打开了 **ImageHost → Dashboard**，Trilium 也会弹出提示条并提供 **打开安全设置** 的快捷入口）。
   - 对于无头服务端或 Docker 部署，也可以直接在数据目录的 `config.ini` 中配置：
     ```ini
     [Security]
     backendScriptingEnabled=true
     ```
3. 确保导入 ZIP 时取消勾选了 **安全导入（Safe import）**，随后重新打开或刷新 **ImageHost → Dashboard** 即可加载。

## Cloudinary 免费账号配置

1. 前往 [cloudinary.com](https://cloudinary.com/) 注册免费账号。
2. 登录 Cloudinary 控制台，进入 **Dashboard / Programmable Media → API Keys** 页面，获取 **Cloud Name**、**API Key** 与 **API Secret**。
3. 使用以下**任意一种方式**完成配置（两种方式**双向同步**）：
   - **方式 A：直接在 Trilium 笔记属性栏添加 `#标签`（最快）**
     在 **`ImageHost → Data → Settings`**（推荐，升级时自动保留）或 **`ImageHost`** 根笔记的属性栏中添加：
     ```text
     #provider=cloudinary #cloud=你的CloudName #apiKey=你的APIKey #apiSecret=你的APISecret #folder=trilium/images
     ```
     *（读取时同样兼容 `#cloudName` 和 `#key` 别名；`#folder` 与 `#instanceName` 为可选项。）*
   - **方式 B：在插件 Settings 界面填表单**
     打开 **ImageHost → Dashboard → 设置（Settings）→ 添加实例**，填入 Cloud 名称、API Key 与 API Secret（或留空 API Secret 并填凭证别名改走环境变量），点击 **保存实例**。主实例会自动把 `#provider`、`#cloud`、`#apiKey`、`#apiSecret`、`#folder`、`#credential` 同步写入 `Data/Settings` 笔记标签。
4. 点击 **凭证状态（Credential）** 确认显示「凭证已配置」，再点 **测试连接（Test）** 验证 Cloudinary `ping` 接口。

## API 凭证配置方法

后端按以下优先级解析 API Secret（且**绝不**将 Secret 值返回给前端 DOM 或上传历史）：

1. **优先读取笔记标签 `#apiSecret=<密钥>`**：挂在 `Data/Settings`（或 `ImageHost` 根笔记，以及 `Data/Instances` 下的额外实例子笔记）上，随 Trilium 同步自动生效，免配环境变量。
   > **安全提示**：普通 Trilium 笔记的标签会保存在 Trilium 同步数据库中。如果希望密钥完全不进入同步笔记库，可不写 `#apiSecret`，改用下方的环境变量方案。
2. **回退读取后端环境变量 `TRILIUM_IMAGEHOST_SECRET_<ALIAS>`**：未设置 `#apiSecret` 且配置了 `#credential=<ALIAS>` 时自动回退：

```text
TRILIUM_IMAGEHOST_SECRET_<ALIAS>
```

- `<ALIAS>` 须满足 `^[A-Z][A-Z0-9_]{0,39}$`（例如别名为 `PERSONAL` 时，后端读取 `TRILIUM_IMAGEHOST_SECRET_PERSONAL`；备用账号可设为 `BACKUP`，对应 `TRILIUM_IMAGEHOST_SECRET_BACKUP`）。
- **桌面端与服务端拥有独立的后端运行环境**：若不使用 `#apiSecret` 标签而改用环境变量，需在桌面端与服务端**两边各自的运行环境**中分别配置对应的环境变量。

### Docker 环境变量配置示例

`docker-compose.yml`：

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
      - TRILIUM_IMAGEHOST_SECRET_BACKUP=你的备用Cloudinary_API_Secret
```

修改环境变量后请重建/重启容器使其生效。

### 桌面端凭证配置方法

配置环境变量后，请**完全退出并重新启动 Trilium 桌面端**，以确保 Electron 主进程及后端脚本进程继承新变量。

- **Windows（PowerShell，永久用户环境变量）**：
  ```powershell
  [Environment]::SetEnvironmentVariable("TRILIUM_IMAGEHOST_SECRET_PERSONAL", "你的Cloudinary_API_Secret", "User")
  ```
  或仅在当前终端会话中临时启动：
  ```powershell
  $env:TRILIUM_IMAGEHOST_SECRET_PERSONAL="你的Cloudinary_API_Secret"
  & "$env:LOCALAPPDATA\trilium\trilium.exe"
  ```
- **macOS**：
  在启动 Trilium 前设置（持久化可写入 LaunchAgent plist）：
  ```bash
  launchctl setenv TRILIUM_IMAGEHOST_SECRET_PERSONAL "你的Cloudinary_API_Secret"
  ```
- **Linux**：
  在 `~/.profile`、`~/.config/environment.d/trilium-imagehost.conf` 中导出，或通过启动命令传入：
  ```bash
  TRILIUM_IMAGEHOST_SECRET_PERSONAL="你的Cloudinary_API_Secret" trilium
  ```

## 应用升级及数据保留方法

TriliumNext v0.108.0 导入 ZIP 时会**重新映射所有笔记 ID**，因此重复导入新版 ZIP **不会**原地覆盖旧版，而是会创建一棵新的 `ImageHost` 笔记子树。升级并保留全部已有配置与历史记录的步骤如下：

1. **备份数据库**（建议每次升级前先备份 Trilium 数据目录）。
2. 将新版本 `trilium-imagehost-vX.Y.Z.zip` 导入到 Trilium（取消勾选 **安全导入**），此时会生成一棵新的 `ImageHost` 笔记树。
3. 打开**新版**子树下的 `ImageHost → Runtime → HTML → Frontend → ImageHostService` 笔记，将其 **`~imageHostData`** 关系的目标修改为指向**旧版** `ImageHost → Data` 笔记。
4. 将**旧版** `Data` 笔记移动到**新版** `ImageHost` 下（或保留在原位置），删除新版自带的空白 `Data` 笔记。
5. 打开**新版** `ImageHost → Dashboard`，确认原有实例、偏好设置及图片库历史记录均完整显示。
6. 确认 `Data` 已安全移出且新版运行正常后，再删除**旧版** `ImageHost` 笔记子树。

> 数据笔记带有 `schema: 1` 版本标识。如未来版本升级数据结构，后端会显式校验 schema 版本，避免静默损坏历史数据。

## 本地开发及构建方法

环境要求：Node.js LTS（`>=22.12`）与 `pnpm`。

```bash
pnpm install        # 安装依赖
pnpm dev            # 启动本地 UI 调试服务 http://127.0.0.1:4173（使用 Mock Bridge 与 Mock Provider）
pnpm typecheck      # TypeScript 严格类型检查
pnpm test           # 运行核心单元测试（Registry、签名、队列、用量转换、持久化）
pnpm build          # 构建自包含的 dist/frontend.js 与 dist/backend.js
pnpm package        # 构建并生成 release/trilium-imagehost-v<version>.zip 及 .sha256
pnpm verify         # 校验 ZIP 元数据、笔记关系、哈希值及无凭证泄露
```

本地调试代码（`dev/`）不会进入 `dist/` 和最终安装 ZIP。

## 发布新版本的方法

1. 修改 `package.json` 中的 `"version"`（例如 `0.2.0`）。
2. 提交变更并推送与版本号一致的 Git Tag：
   ```bash
   git tag v0.2.0
   git push origin main --tags
   ```
3. GitHub Actions 的 `Release` 工作流会自动执行完整 `CI` 检查、校验 Tag 与 `package.json` 及 `HEAD` 一致性、校验 SHA-256，并创建或更新对应 GitHub Release，附带：
   - `trilium-imagehost-v0.2.0.zip`
   - `trilium-imagehost-v0.2.0.zip.sha256`
   - 自动生成的 Release Notes
4. 手动通过 `workflow_dispatch` 触发时，若未填写 `version` 输入项则仅构建并上传 Artifact，不会发布 Release。整个 CI / Release 过程无需任何真实 Cloudinary 凭证。

## 新增 Provider 开发指南

本项目采用静态 Provider Registry 注册，新增图床只需三步：

1. 定义 `Definition`（标识、名称、能力声明 `capabilities`、配置表单 `fields` Schema 及校验函数 `validate`）。
2. 实现前端 `ImageHostProvider`（可按需采用浏览器直传、后端签名直传或后端中转上传）以及对应的后端处理函数。
3. 在 `src/frontend/entry.ts`（`new Registry(...)`）与 `src/backend/service.ts`（`providers` 映射表）中注册新 Provider。

### 最小示例

```ts
// src/providers/example/definition.ts
import type { Config, Definition, Field } from "../../core/models"

const fields: Field[] = [
  { key: "endpoint", label: ["Endpoint", "接口地址"], pattern: "https://[a-zA-Z0-9.-]+(?:/.*)?", identity: true },
  { key: "credential", label: ["Credential alias", "凭证别名"], pattern: "[A-Z][A-Z0-9_]{0,39}", placeholder: "EXAMPLE" }
]

export const exampleDefinition: Definition = {
  id: "example",
  name: "Example Host",
  fields,
  capabilities: {
    upload: true,
    delete: false,         // 不支持的能力会在 UI 中自动隐藏或提示
    list: false,
    usage: true,           // 可选：无用量接口时设为 false
    uploadProgress: true,
    cancellation: true
  },
  validate(config: Config) {
    for (const f of fields) {
      const value = config[f.key] ?? ""
      if (!new RegExp(`^(?:${f.pattern})$`).test(value)) throw Error(`Invalid ${f.label[0]}`)
    }
  }
}
```

```ts
// src/providers/example/client.ts
import type { ImageHostProvider, UsageMetric } from "../../core/models"
import type { Bridge } from "../../core/bridge"
import { exampleDefinition } from "./definition"

export function exampleProvider(call: Bridge): ImageHostProvider {
  return {
    ...exampleDefinition,
    test: instance => call("test", instance.id),
    parseResult(_instance, raw) {
      const r = raw as { id: string; url: string; width: number; height: number; bytes: number; mime: string }
      return { remoteId: r.id, url: r.url, width: r.width, height: r.height, bytes: r.bytes, mime: r.mime, metadata: { id: r.id } }
    },
    async upload(instance, input) {
      const ticket = await call("sign", { instanceId: instance.id, id: input.id })
      // 使用 XMLHttpRequest 上传（回调 input.progress 并响应 input.signal 取消），
      // 随后调用 this.parseResult(instance, response) 返回标准化 Asset。
      void ticket
      throw Error("Implement transport here")
    },
    usage: (instance): Promise<UsageMetric[]> => call("usage", instance.id)
  }
}
```

只要 Provider 的 `usage()` 返回标准 `UsageMetric[]`（`{ id, label, used, limit?, unit, resetAt?, description? }`），**用量（Usage）** 页面即可自动渲染对应的额度卡片与进度条。

## 已知限制

- **v0.1.0 仅内置 Cloudinary**：第一期仅实现了 Cloudinary Provider，其他图床可按上述指南扩展。
- **标签 `#apiSecret` 与环境变量权衡**：在普通 Trilium 笔记上配置 `#apiSecret` 会随笔记库同步（后端不会回传给前端页面）；如需严格避免密钥落盘到同步库，请留空 `#apiSecret` 并改用 `TRILIUM_IMAGEHOST_SECRET_<ALIAS>` 环境变量（桌面端与服务端需分别配置）。
- **前端 SHA-256 去重依赖安全上下文**：浏览器 `crypto.subtle.digest` 仅在 HTTPS、`localhost` 或 Trilium 桌面端（`trilium-app://`）下可用；纯 HTTP 局域网部署的 Web 端如需使用去重请启用 HTTPS，否则关闭去重选项。
- **ZIP 导入不支持自动原地升级**：受限于 Trilium v0.108.0 导入时重映射笔记 ID 的机制，升级需按上述步骤重新关联原 `Data` 子树。
- **默认禁止 SVG 上传**：由于 SVG 可能包含可执行脚本，当前默认拦截 SVG 文件。
