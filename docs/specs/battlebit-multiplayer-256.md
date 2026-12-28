# 技术方案 — BattleBit Remastered 多人版（Go 权威服 + Three.js 客户端，128v128）

> 状态：Ready for implementation（wayfinder 地图已闭合，可拆实施工单）
> 关联决策：GitHub issue devcxl/battlebit#39 及子票 #40–#51
> 关联 ADR：ADR-4（权威服与同步）、ADR-5（服务拆分与鉴权）、ADR-6（客户端渲染重写）、ADR-7（地图与破坏管线）、ADR-8（原版模型转 JSON 模型数据管线）、ADR-9（音效资产策略）
> 适用仓库：monorepo（`server/` + `client/` + `shared/` + `legacy/`）
> 基线事实：BattleBit Remastered 线上 `Production 2.2.5 Hotfix`（2026-12-28 公开 API 实测）；本项目工程目标 256 人/单局，BattleBit 实际官方最大为 127v127（254 人）

## 1. 目标与非目标

### 1.1 目标

- 浏览器内复刻 BattleBit Remastered 的**核心玩法圈**：128v128（256 人工程上限）Conquest 大战场、5 兵种完整装备、47 把武器 + 完整附件、3 类载具、大面积可破坏建筑、完整医疗与小队的近距离语音/文字聊天。
- **模型与音效**：人物/枪械/载具采用原版游戏模型离线解包后转换并改形的 JSON 模型数据，客户端加载时按数据生成对应模型；音效优先使用 CC0，无合适 CC0 时使用原版音效离线转换/处理后的数据（贴图仍走程序化/CC0）。
- **Golang 权威服务器**：60Hz 固定 tick、单进程多 Room、兴趣管理、位压缩快照、客户端移动预测与延迟补偿；单机 Docker Compose 起步，可水平扩展。
- **Three.js 客户端**：全新重写（`client/`）；GPU 实例化蒙皮（VAT）渲染 256 人；128m 分块合批；三档画质 + 动态分辨率；桌面 60fps 目标。
- **交付物**：一套可交接的实施规格 + 分 6 个风险优先里程碑的交付计划；本规格所有数值缺口标注为可调**设计参数**，不冒充 BattleBit 官方事实。

### 1.2 非目标（首版不做）

- 皮肤、商城、饰品、付费/经济系统；等级/货币/库存/解锁进度；排位匹配、赛季、通行证、成就与全球排行榜。
- 商业/内核反作弊（浏览器不可行）；首版只做服务端权威、输入/命令合法性校验与限流。
- 直接分发 BattleBit 原版原始模型/贴图/音效文件（仅允许离线解包、转换与改形/处理后的自有产物入库：模型 JSON、音效数据；贴图仍走程序化/CC0）；Saltline 代码/资源复用（其仓库无 LICENSE，仅独立重写思路）。
- 3.0 Operation Overhaul 未上线内容；地形破坏（沿用高度场不可破坏）。
- 完整载具阵容（坦克/船/更多机型）与两栖载具；载具真实刚体物理。
- Squad Leader 兵种（线上已禁用）、小队类型（2.2.4）、Clan 12 人小队；squad points 经济与工事点数体系。
- 队长语音频道、全局/指挥官语音广播、好友/组队面板、语音录音与审核后台、屏蔽词/举报 UI。
- 玩家自建房/房间密码；首版只做配置化官方房间池。
- 首版联机客户端不含离线训练场（旧单机冻结为 `legacy/`；训练场后续用新渲染管线重建）。
- 移动端触控、主机平台、Steam 集成；本地化/无障碍/手柄支持；观战/回放/录像。
- 多节点 Room 调度实现（仅保留按 Room 扩展的设计方向）；蓝绿/滚动升级（首版接受短维护窗口）。
- 首版 GUI 地图编辑器（先做 JSON + prefab + CLI + 调试叠加层）。

### 1.3 与旧单人版的关系

- 现有 `src/` 冻结为 `legacy/`（只读参考、独立可运行、不接入联机、不参与新部署构建）。
- 本规格**取代**旧单人技术方案中关于联机范围外的条款；旧文档只对 `legacy/` 有效。
- 旧 400m 地图数据转为统一地图格式，作为新渲染器的首个场景与性能/回归试金石（≤32 人调试房）。
- 5 个 CC0 GLB 资产可作占位/兜底并重新烘焙为 VAT；多人版正式人物/枪械/载具模型改用原版转换的 JSON 模型数据；音效按「有 CC0 用 CC0，无合适 CC0 用原版转换」策略；旧 UI/相机/武器代码不拷贝。

## 2. 总体架构

### 2.1 仓库结构（monorepo）

```
server/
├── api/                 # Go：REST、OAuth2、账号、档案、战绩查询、MySQL 唯一写者
├── game/                # Go：游戏网关（WebTransport/WS）、Room 池、权威仿真、战绩上报
├── internal/            # Go 内部共享包（协议生成物、配置、服务令牌）
└── migrations/          # golang-migrate SQL 迁移（sqlc 生成查询）
client/                  # 全新 React + Three.js + Vite 工程（无旧代码拷贝）
├── src/render/          # 渲染管线（chunk 合批、实例化、VAT、画质档位）
├── src/net/             # 传输抽象、输入/预测/和解、快照插值
├── src/ui/              # React UI 壳（登录/服务器/兵种/菜单/HUD/结算/设置）
└── src/boot/            # 客户端装配（ClientCore + store + 渲染循环）
shared/
├── protocol/            # 协议 schema 单一来源、Go/TS 生成物、golden 测试向量
├── maps/<map>/source.json   # 地图源数据
├── models/              # 人物/枪械/载具 JSON 模型数据（改形后）+ manifest
├── audio/               # 音效资产（CC0 优先 + 原版转换音效）+ manifest
└── data/                # 武器/附件/兵种/载具/Rules 配置表（语言中立数据）
tools/model-import/      # 离线解包、转换、改形脚本与 JSON 模型 schema 校验
tools/audio-import/      # 离线提取、转换、处理音效脚本与清单校验
legacy/                  # 冻结的旧单人版（原 src/ + 必要配置）
docs/                    # specs / adr / prd / dev（本规格与记录）
docker-compose.yml       # api / game / mysql / caddy 四服务
Caddyfile
```

### 2.2 运行时拓扑

```mermaid
flowchart LR
  Browser["浏览器客户端<br/>client/"] -->|HTTPS 443 TCP: 静态 /api /ws| Caddy
  Browser -->|WebTransport UDP 443/4433| Game["game 服务<br/>Go 游戏网关 + 多 Room"]
  Caddy -->|/api| API["api 服务<br/>Go Gin + sqlc"]
  Caddy -->|/ws WebSocket 回退| Game
  API -->|sqlc 唯一写者| MySQL[(MySQL)]
  Game -->|POST /internal/matches<br/>服务令牌| API
  API -->|GET /internal/rooms<br/>服务令牌 + 1–2s 缓存| Game
```

- `api` 与 `game` 拆分为两个容器；`game` 不直连 MySQL。
- Caddy 只负责 443/TCP（静态站点、`/api`、`/ws`），**不代理 WebTransport**。
- `game` 直出 UDP 端口提供 WebTransport，挂载 Caddy ACME 证书只读卷并监听重载；不套 Cloudflare 代理（Cloudflare 橙云/Tunnel/Workers 不支持 WebTransport 源站透传）。
- MySQL 与内部端口仅内网；密钥走 `.env` / Docker secrets，不入库。

### 2.3 关键依赖与版本约束

- Go：Gin（`api`）、`sqlc` + `golang-migrate`（MySQL）、`quic-go` + `webtransport-go`（WebTransport，需锁定配套版本；v0.x 安全公告需跟踪，≥v0.14.0）、`coder/websocket`（WS 回退，避免低维护的 gorilla/websocket）。
- 客户端：React 19、Three.js（npm 依赖）、Vite；RNNoise WASM（BSD-3，需登记许可）；不引入 R3F。
- 浏览器基线：WebTransport 需 Safari 26.4+（Chrome/Edge 97+、Firefox 114+）；WebCodecs Opus 需 Chrome/Edge 94+、Firefox 130+、Safari 26+；不满足时按降级策略处理。

## 3. 协议与同步

### 3.1 传输与消息分级

| 通道 | 承载 | 语义 |
| --- | --- | --- |
| WebTransport datagram | 输入、快照、语音帧（单包 ≤1000B，带序号，可丢弃过期） | 低延迟尽力而为 |
| WebTransport 可靠流 | 认证、事件、聊天、关键帧（需要可靠时） | 有序可靠 |
| WebSocket 回退 | 同一套二进制消息，全走可靠有序 | 自适应降频（快照 20Hz→10Hz 等） |

- 连接建立后**首帧携带 EdDSA access token 认证**（不把 token 放 URL）；握手严格校验协议版本，不匹配直接拒绝并提示更新；带心跳、空闲超时、每连接消息速率/大小上限。
- 只有 `game` 接受游戏会话连接，`api` 负责签发令牌与查询。

### 3.2 协议编码与单一来源

- 高频同步（输入、快照、破坏增量位图等）：手写**位压缩二进制**（位置/朝向按约定量化，delta + 周期关键帧）。
- 事件/控制消息：Protobuf；`shared/protocol` 为单一来源，Go/TS 双端实现并共享 golden 测试向量；CI 校验 100% 兼容。
- 坐标与朝向统一 **Three.js 相机约定**：`yaw=0` 朝 `-Z`、弧度制、`pitch` 限 ±89°、位置以米量化；`shared/` 固化测试向量并同步修正训练场 Bot 约定。
- 协议版本不匹配拒绝连接；同一版本内 schema 只增不改（破坏性变更升版本）。

### 3.3 权威仿真与 tick

- 每个 Room 一个独立 goroutine；固定 **60Hz** 步长（1/60s），固定阶段顺序：
  `输入 → 移动/碰撞 → 武器/伤害 → 投掷物/载具 → 占点/规则 → AOI/快照`
- 确定性可回放（同种子 + 同输入序列）；Room 间不共享可变状态；实体使用 Room 内稳定 `uint32` 槽位；所有状态变更在 tick 内串行。
- 服务端逻辑以 Go 重写，参考旧 TS 算法与测试向量，并修正 legacy 遗留风险：yaw 约定冲突、占点无进度回退、非确定性 ID、400m 硬编码。

### 3.4 兴趣管理（AOI）与快照

- 空间网格 **64m** 单元；AOI 半径约 **128m**，**16m 滞回**；近距 **20Hz** / 远距 **10Hz** 快照。
- 自己、小队、据点与事件常发；新进入 AOI 发全量，范围内发 delta；按客户端已确认基线做 delta + 周期关键帧。
- 预算依据（调研粗算）：256 人全量 20Hz 快照约 493 kbps/客户端、~126 Mbps 出口，不可行；AOI + delta 后约 64–128 kbps/客户端、16–33 Mbps 出口。
- 每 Room 资源预算：**≤1 vCPU、≤256MB 内存、出口带宽 ≤40 Mbps**；M1 实测验证，单机 4C8G 先跑 1 个 256 人 Room + 基础设施。

### 3.5 客户端预测、和解与延迟补偿

- **仅本地玩家移动**做客户端预测：输入带序号；服务器回传已处理序号与权威状态；客户端回滚重放未确认输入并平滑校正。
- 开火、换弹、切枪、手雷、载具、破坏、占点全部服务器裁决，客户端只做视觉回显（开火/后坐/曳光/命中反馈）。
- **投射物弹道**（取代此前 hitscan 裁决）：子弹按初速飞行；狙击/DMR 启用重力下坠（每武器可配 `gravity` 系数，其它枪械默认无下坠）；射程/生命周期按武器配置。
- 命中判定：服务器在开火时按 RTT 回溯目标位姿历史（约 200ms 缓冲），再沿弹道步进（含重力）判定；客户端不预测弹道。
- 基础反作弊：不接受客户端位置；校验输入率/时间戳/移动参数、射速/弹药/换弹/切枪/兵种与冷却、占点与重生请求；连接与消息限流、大小上限、单账号并发连接限制、踢出与审计日志。

### 3.6 破坏与语音在协议中的位置

- 破坏状态：服务器权威持有部件状态（位图/集合）；关键帧与新加入发全量，进行中用可靠事件流发增量；客户端收到事件替换为预破碎碎块并本地播放动画（详见 §5.4）。
- 语音帧：自定义小包头（seq/时间戳/频道标志）+ Opus 20ms 帧走 WebTransport datagram；WS 回退封装为二进制消息（详见 §7）。

## 4. 服务端（Go）

### 4.1 服务划分与数据归属

- `api`：Gin HTTP API，OAuth2/本地账号认证、JWT 签发、档案/战绩查询、服务器列表；**MySQL 唯一写入者**，拥有 schema 与迁移（sqlc + golang-migrate）。
- `game`：WebTransport/WS 游戏网关、Room 池与权威仿真、`/internal/rooms`、战绩上报；不直连数据库。
- 服务间：`api → game` 查询 `/internal/rooms`（1–2s 缓存）；`game → api` 对局结束 `POST /internal/matches`（服务令牌认证，失败重试）。
- JWT：**EdDSA（Ed25519）** access token 15 分钟；`api` 持私钥签发，`game` 只持公钥验签。

### 4.2 Room 模型与生命周期

- 每 Room 独立 goroutine / 世界实例；单进程多 Room；Room 间不共享可变状态。
- 配置化**官方房间池**：启动/按需创建、空房延迟回收、满员自动开新房或排队；首版不做自建房与房间密码。
- 通过 `/internal/rooms` 向 `api` 的 `/api/servers` 报告人数与状态。
- 扩展方向：按 Room 调度到节点（多节点注册/路由细节见 §11 未决项）。

### 4.3 服务端模块建议

| 模块 | 职责 |
| --- | --- |
| `room` | 60Hz tick 循环、固定阶段、实体槽位、确定性 RNG、回放测试入口 |
| `physics` | 2m 高度场 + AABB 空间哈希、胶囊逐轴扫掠、投射物 DDA/slab、破坏碰撞更新 |
| `combat` | 武器/附件状态机、投射物模拟与延迟补偿、伤害/护甲/衰减、手雷/放置物 |
| `vehicles` | 装甲车/卡车/直升机简化物理、座位、武装、刷新/维修、碰撞碾压 |
| `capture` / `rules` | 占点进度（先回退后反转）、票数/掉票/时限/胜负、spawn lock、重生点 |
| `squad` / `medical` | 8 人小队、队长信标、标记、倒地/流血/拖拽/救起、Medic Kit |
| `net` | 传输抽象（WebTransport/WS）、AOI 订阅、快照构建与位压缩编码、事件增量、速率限制 |
| `voice` | 语音帧过滤转发（空间 25m 最近 8 路、小队全图），不解码不混音不落盘 |
| `stats` | 内建 stats 端点、pprof、压测指标计数 |

### 4.4 REST API 边界

- `/api/auth/*`：注册、登录、刷新、登出；`/oauth2/authorize/{provider}`、`/oauth2/callback/{provider}`（首版仅 GitHub）。
- `/api/me`、`/api/me/stats`、`/api/players/{id}/stats`、`/api/servers`、`/api/health`。
- JSON + JWT Bearer；`/api/servers` 由 API 带服务令牌查询 `game` 的 `/internal/rooms`（1–2s 缓存）。
- OAuth 回调成功后 302 带**一次性 code** 回前端，前端用 code 换 token（JWT 不进 URL/历史）；一次性 code 存 API 内存，TTL 60s。

## 5. 客户端渲染（新 `client/`）

### 5.1 架构与 React 边界（延续 ADR-1）

- **React 仅 UI 壳**：登录、服务器列表、兵种/配装、菜单、HUD、结算、设置；快照订阅节流至 10Hz + 命令 API；高频数据不进 React 状态树。
- **Three.js 只读客户端世界快照**并做插值渲染；世界空间标记/名牌由 Three.js 层处理，HUD/菜单用 DOM。
- 新 `client/` 不拷贝旧 UI/相机/武器代码；旧 `src/` 冻结 `legacy/`。

### 5.2 静态世界与角色渲染

- **128m chunk 分块**：每 chunk 内按材质合批（每材质 1 mesh）+ 视锥剔除。
- 重复物体（树/集装箱/弹痕等）用 `InstancedMesh`。
- 可破坏部件独立于静态合批（按 prefab/部件组），碎块池复用。
- **全量 GPU instanced skinning**：共享骨骼 + 构建期烘焙**顶点动画纹理（VAT）**；`InstancedMesh` 单批绘制，实例属性只含位置/朝向/动画状态/时间偏移；顶点着色器采样 VAT，不再逐人 `SkinnedMesh`/`AnimationMixer`；玩家第一人称独立层除外；载具同管线；武器/装备独立实例批次或并入实例管线。
- 不做每帧平面反射。

#### 5.2.1 模型数据管线（JSON，2026-12-28 更正）

- 人物、枪械、载具模型来源改为 **BattleBit 原版模型离线解包 → 转换脚本重构为自有 JSON 模型数据**：几何（顶点/法线/UV/索引）、骨骼/权重、动画、材质槽与 LOD/预制件元数据。
- 原始解包文件（原始模型/贴图/音频/游戏包）**不入库、不随构建产物分发**；只有转换并改形后的 JSON 模型数据与 schema/工具脚本入库（`shared/models/`、`tools/model-import/`），manifest 记录来源与每项改动。
- **改形处理**（降低与原文相似度）：减面/重拓扑、节点/骨骼/材质重命名、材质槽简化、去除/替换原贴图、调整部件比例与细节、去除未使用动画与附件；贴图仍使用程序化/CC0 方案（不提取原版贴图）；音效按 §5.7 策略（CC0 优先，无合适 CC0 用原版转换音效）。
- **加载与渲染**：客户端按 JSON manifest 数据驱动加载模型；构建期可把 JSON 几何/动画烘焙为实例化几何包与 VAT（供 256 人渲染），但不得硬编码模型网格；无对应 JSON 模型时回退 CC0/程序化占位模型。
- **风险声明**：「适当调整」降低相似度但不当然消除版权/衍生作品风险；原始资源与解包工具仅本地离线使用，公开发布或商业化前需进行授权与法务评估。

### 5.3 光照、阴影、后处理与画质

- 主方向光 + 半球/环境贴图；阴影跟随/CSM（近 50–80m 覆盖、2048 map、隔帧更新、可关）。
- 后处理默认仅色调映射 + FXAA + 可选轻量 Bloom；AO/体积光/运动模糊仅 high 档可选且默认关；不支持 PCSS。
- 轻量 `onBeforeCompile` 材质补丁（宏观噪声/磨损/湿润），`customProgramCacheKey` 控制 shader 变体；后处理失败回退前向。
- 画质档位 low/medium/high（自动检测 + 用户可覆盖）；像素预算 low 1M / medium 1.5M / high 2.3M，DPR ≤2；动态分辨率 0.6–1.0；超阈自动降档顺序：Bloom → 阴影 → 粒子密度 → 分辨率 → 关阴影。
- 程序化资源：构建期预生成/缓存纹理、图集与程序化兜底音频；运行时加载阶段 Worker/OffscreenCanvas 分片生成轻量贴图（每片 ≤50ms / 每帧 ≤6ms）并显示进度；关键音先就绪、其余异步；Vite 分包缓存，不做单 HTML 内联。模型 JSON 的构建期烘焙（几何/VAT/实例化批次）与程序化资源预生成同属构建期步骤；音效来源与处理见 §5.7。

### 5.4 破坏的客户端表现

- 客户端收到破坏事件后替换为预破碎碎块并本地播放动画（动画不联网、碎块不参与碰撞）。
- 坍塌废墟由同源碰撞盒表达；AOI 网格不因破坏改变；训练场 NavMesh 仅离线。

### 5.5 Saltline 借鉴边界

- 借鉴（独立重写思路）：按材质合批 + 标签图集、动态实例化批次 + 对象池、画质档位/动态分辨率/自动降级与失败回退、第一人称武器独立层、隔帧/按需阴影、`onBeforeCompile` 轻量材质补丁、构建期程序化资源预生成。
- 不照搬：每帧平面反射、10+ pass 重后处理默认栈、整关无 LOD 巨型合并、静态一次性阴影包围盒、资源全量运行时现算、单 HTML 内联。
- **不复制 Saltline 任何代码/资源**（其仓库无 LICENSE）。

### 5.6 渲染验收

- 旧 400m 图转新格式后关键机位/关键要素视觉检查（不要求像素级对比旧渲染器）。
- 三档性能基准：RTX 3060@1080p high ≥60fps；GTX 1050@1080p medium ≥60fps；核显 low ≥30fps（256 压力场景）。
- 预算：draw calls <400、可见三角形 <600k、后处理 ≤2ms。
- 256 人压力场景（含载具/破坏/粒子）稳定通过；三者全过才切换联机客户端使用新渲染器。

### 5.7 音效资产策略（CC0 优先 + 原版兜底，2026-12-28 更正）

- **优先级**：每个音效槽位先在 CC0 资源中匹配（登记来源、授权、SHA-256）；有合适 CC0 就使用 CC0。
- **原版兜底**：无合适 CC0 时，从本地 BattleBit 原版游戏离线提取对应音效，经转换/处理为项目音频格式（Opus/OGG/WAV + 元数据）入库 `shared/audio/`；处理包括重编码、裁剪、变调、EQ、响度归一、去尾、重命名等；manifest 记录游戏版本、来源与改动。
- **原始文件不入库**：原始解包音频/游戏包与解包工具不入库、不随构建产物分发；仅转换/处理后的自有产物入库。
- **程序化兜底**：无需原版或 CC0 的通用提示音可用程序化 DSP 合成；语音聊天链路（WebCodecs Opus + RNNoise，§7.9）不受本策略影响。
- **加载**：构建期缓存/预处理（切片、归一化、变体），运行时按声音池/优先级加载；关键音先就绪、其余异步。
- **风险声明**：原版音效转换/处理降低相似度但不保证不构成版权侵权；公开发布或商业化前需法务评估，必要时回退 CC0/程序化。

## 6. 地图、碰撞与破坏

### 6.1 尺度与地图

- 新 128v128 图：地形 **2km×2km（2048m）**，可玩区约 **1.5km×1.5km（1536m）**，Conquest 4–5 个据点，双方出生区在两端。
- 地形不可破坏；越界倒计时击杀。
- 旧 400m 单人图迁到统一地图格式，作 ≤32 人联机调试房与新渲染器首个场景（不进入 128v128 官方房间池）；离线训练场后续用新管线重做。

### 6.2 地图数据格式与管线

- `shared/maps/<map>/source.json`：程序化种子/高度图引用 + prefab 实例列表 + 据点/出生区/载具点。
- 统一 Go 烘焙工具产出**服务端碰撞包**与**客户端渲染包**（同源、带内容哈希，CI 校验）；确定性生成可复现。
- 首版不做 GUI 编辑器：JSON + prefab 库 + 程序化生成 + Go CLI 校验/烘焙 + 客户端调试叠加层（碰撞盒/高度场/据点/出生区可视化）；后续再评估浏览器编辑器。

### 6.3 服务端碰撞

- 2m 地形高度场（双线性采样）+ 静态盒体（建筑/掩体/破坏部件）空间哈希（8m 单元）。
- 玩家胶囊近似 AABB 逐轴扫掠，支持 ≤0.4m 台阶自动上步。
- 投射物/射线查询：DDA 高度场 + slab 盒体。
- 全部参数化，不硬编码 400m 地图尺寸。

### 6.4 大面积破坏

- 建筑由 **prefab 部件**（墙段/窗/门/楼梯/柱等）组成，部件级可破坏；HP/材质/碰撞盒/预破碎碎块网格定义在 prefab。
- 树木/掩体/工事同一体系；地形不可破坏。
- 部件受击按伤害表扣 HP；爆炸按 LOS 遮挡衰减。
- **坍塌**：受损部件比例 ≥ 阈值（默认 60%，可配）或关键承重部件被毁时触发；坍塌时剩余部件转废墟并生成简化废墟静态碰撞盒。
- 阈值/伤害表在配置中可调，并标注为设计选择（官方未公开精确值）。
- 同步：服务器权威部件状态位图；关键帧与新加入全量、进行中可靠事件增量；碎块不参与碰撞。

## 7. 玩法内容

> 事实基线来自 BattleBit 2.2.5 公开资料（Wiki/官方补丁/公开 API），标注为「未知/推断」的条目在本项目中作为可调设计参数。完整事实报告见 `research/battlebit-facts` 分支 `docs/dev/research/battlebit-facts.md`。

### 7.1 兵种与装备

- 5 个可选兵种：**Assault / Medic / Engineer / Support / Recon**；队长为身份（任意兵种可当）。
- 不做 Squad Leader 兵种（线上已禁用）、不做小队类型与 Clan 12 人。
- **按 2.2.5 全量实现兵种装备与被动**：Riot Shield、Grappling Hook、Air Drone、Sledge/Pickaxe、Ammo/Medic Kit、拖拽、放置工事与修复、C4/地雷数量上限（C4 6 / 地雷·阔剑 4）、工具对部件破坏等。
- 地形破坏不做；未公开数值作为可调设计参数。

### 7.2 武器、附件与数值

- 全部 **47 把**武器默认解锁（不做等级/货币/库存），按兵种武器池限制；9 大类别（AR/Automatic、Carbine、PDW、SMG、LSG、LMG、DMR、Sniper、Pistol）。
- 完整附件系统：按 BattleBit 槽位（瞄具/枪口/下挂/弹匣等）全量实现。
- 数值以 Wiki/公开面板为初始表，缺失/冲突项标注为可调设计参数，后续实测校准。
- 护甲/爆头倍率/距离衰减沿用事实基线：子弹先扣护甲再扣本体；爆头 SMG 与大口径外手枪 ×1.2、狙击 ×1.9、其余 ×1.5；DMR 几乎无距离衰减；狙击远距增伤（官方精确阈值未知，标设计参数）；对直升机等轻载具用 L-Armor、APC 等用 H-Armor。

### 7.3 弹道与伤害

- 服务器权威投射物：初速、射程/生命周期、每武器可配重力系数；狙击/DMR 启用重力下坠，其它枪械默认无下坠。
- 命中判定按 §3.5：开火时刻 RTT 回溯目标位姿 → 沿弹道步进（含重力）。
- 客户端不预测弹道，只表现开火/曳光/命中反馈。

### 7.4 载具

| 载具 | 座位 | 武装 | 备注 |
| --- | --- | --- | --- |
| 装甲车 | 9 座 | 驾驶 25mm 自动炮 | 不做两栖 |
| 卡车 | 6 座 | 无武装 | 运输 |
| 直升机 | 8 座 | 乘客位可操作两侧 M134 | 不做运输机型以外的更多机型 |

- 刷新：基地/己方据点配置点刷新，冷却 2–3 分钟（可配），上限按地图配置。
- 基地维修站补给；工程兵 RPG-7/C4/反载具雷反制；载具可碾压步兵。
- 服务器权威简化物理（地面约束 + 简化飞行模型），客户端插值渲染、无预测。

### 7.5 Conquest 规则

- 4–5 个据点；每队初始 **500 票**、时限 **30 分钟**。
- 据点落后方按约 **0.5 票/秒 × 据点差**持续掉票；票数归零或时间到票多者胜。
- 占点进度先回退到 0 再反转；敌方进入据点占领区触发 **spawn lock**。
- 所有数值配置化，并标注为设计选择（BattleBit 官方未公开初始票数/bleed/时限精确值）。

### 7.6 倒地、医疗与重生

- 完整医疗体系：血量归零进入倒地/流血；队友可拖拽（F）并用 Bandage 救起；Medic 使用更快且携带 20 个绷带（其他兵种 5–6 个）；Medic Kit 持续治疗/放置治疗包。
- Bandage 自疗 +40 HP（以官方补丁为准，可配）。
- 放弃/流血死亡扣 1 票；重生延迟 5s。
- 重生点：基地、己方据点（敌在占领区则 spawn lock）、小队成员、队长信标、载具内（配置）。

### 7.7 小队系统

- 8 人小队 + 队长身份（任意兵种）+ 小队标记 + 小队重生信标。
- 信标：冷却 2 分钟、可被摧毁、同队同时 1 个；不做 squad points 经济。
- 队员可重生在队内成员/信标/己方据点/基地/载具；不做小队类型与 Clan 12 人。

### 7.8 语音与社交（玩法层规则）

- 空间语音约 25m（距离衰减、敌我皆可听、含倒地）；小队语音全图。
- 按键说话（默认 V 附近 / B 小队，可改键）；用户手势授权麦克风；支持单玩家静音与总开关。
- 文字聊天 All/Team/Squad 三频道（限流与长度上限）；队长与队员标记。
- 不做队长语音频道、全局语音广播、好友/组队面板、录音与审核后台。

### 7.9 语音实现（技术）

- 输入链：麦克风 → AudioWorklet 48kHz 单声道 PCM → RNNoise WASM 降噪（BSD-3，默认开启可关）→ WebCodecs `AudioEncoder`（`opus`，20ms 帧，24–32kbps 可配）。
- `getUserMedia` 请求 `echoCancellation`/`noiseSuppression`/`autoGainControl: true`、`channelCount: 1`；读取 `getSettings()` 展示实际生效并允许开关；提示使用耳机；RNNoise WASM 加载/运行失败回退原生 `noiseSuppression`。
- 自定义小包头（seq/时间戳/频道标志）走 WebTransport datagram；WS 回退同一帧格式封装二进制消息（带 seq，播放端丢弃过期帧）。
- 服务端不解码不混音，仅订阅过滤转发：空间 25m 内、每监听者至多最近 8 个说话者（超出不转发/低优先丢弃）；小队频道仅小队成员、不限距离；客户端按距离衰减/立体声定位；语音帧不落盘不录音；限流 ≤50 帧/秒/客户端 + 单帧上限。
- 抖动缓冲：每说话者独立自适应（目标 60–80ms，上限 150ms），按 seq 排序丢弃过期帧；丢包用上一帧衰减/静音隐藏，不重传；连续丢失超阈静音。
- 带宽与优先级：每路 24–32kbps；每客户端下行最多 8 路（≤约 256kbps）；同一连接内游戏状态/输入优先，拥塞时先降/停远端语音。
- 兼容降级：运行时探测 `AudioEncoder`/`AudioDecoder` 与 `isConfigSupported`，不支持 WebCodecs Opus 时禁用语音并提示（不回退 WebRTC）；WebTransport 失败整连接回退 WS；麦克风被拒仅听不说。
- 设置与 UI：语音总开关、输入设备选择、PTT 键位可改、输入增益/AGC 开关、主音量、空间/小队音量、单玩家静音（本地持久化）、HUD/计分板说话指示与喇叭图标；不做屏蔽词/举报 UI。
- RNNoise 许可证 BSD-3 登记到依赖与许可清单。

## 8. 账号、持久化与部署

### 8.1 账号模型

- 第三方 OAuth2：首版仅 **GitHub**，provider 抽象预留（Google/Discord 后续可加）。
- 本地账号：用户名 + 密码；不强制邮箱验证、无邮件找回；忘记密码通过已绑定 OAuth 登录后重设。
- 绑定：**显式绑定**（登录态下绑定/解绑 OAuth 或设置密码）；按 `provider+subject` 匹配已有身份，不按邮箱自动合并；一个 User 可绑定多个登录身份。
- 令牌：EdDSA JWT access token 15 分钟；opaque refresh token 30 天（HttpOnly/Secure/SameSite=Lax cookie，DB 存哈希；轮换链 + 可撤销，支持多设备）；登出撤销 refresh；游戏连接首帧认证。

### 8.2 MySQL 表（6 张，规范：`t_` 前缀、bigint 雪花 id、`deleted` tinyint、`status` tinyint、`create_time`/`update_time` timestamp(6)）

| 表 | 用途 |
| --- | --- |
| `t_user` | 账号状态 |
| `t_user_identity` | 登录身份（本地用户名哈希 或 OAuth provider+subject，唯一约束） |
| `t_player_profile` | 全局唯一昵称、兵种偏好等档案 |
| `t_match_record` | 对局记录（局号/地图/模式/胜方/时间/时长） |
| `t_match_participant` | 每局每人明细（队伍/击杀/死亡/得分/占点等，唯一 match+user） |
| `t_refresh_token` | 每设备刷新会话（哈希/过期/撤销/轮换链） |

- API 是 MySQL 唯一写入者，拥有 schema 与迁移；游戏服务不直连 DB。
- 武器/附件/载具/规则配置存 `shared/data`（代码与版本控制），不入 MySQL；不做解锁/库存表。

### 8.3 安全基线

- 密码 Argon2id；认证端点按 IP + 账号令牌桶限流；OAuth state + PKCE；`redirect_uri` 白名单（校验 host:port）；CORS 限定前端 origin；统一登录失败文案；JWT 密钥/OAuth secret 仅环境变量；登出撤销 refresh token。

### 8.4 部署（Docker Compose）

- 四服务：`api`、`game`、`mysql`、`caddy`。
- Caddy 443/TCP：静态前端 + `/api`→api + `/ws`→game；不代理 WebTransport。
- `game` 直出 UDP 443（或 4433）WebTransport，挂载 Caddy ACME 证书只读卷并监听重载；不套 Cloudflare 代理。
- MySQL 与内部端口仅内网；密钥走 `.env` / Docker secrets；首版接受短维护窗口、不做蓝绿/滚动升级。
- 基准环境 4C8G 单机单 Room 起步，后续按 Room 调度扩展节点。

## 9. 里程碑与验收标准

### 9.1 里程碑（风险优先，6 个）

| 里程碑 | 核心交付 | 退出标准 |
| --- | --- | --- |
| M0 基座与契约 | monorepo 目录、协议 schema + Go/TS 生成 + golden、地图 JSON/烘焙 CLI 雏形、模型数据 JSON schema + 解包/转换/改形工具雏形（原版人物/枪械/载具）、音效资产清单 + 转换/导入工具雏形、CI 骨架、Compose 四服务骨架、sqlc 迁移、认证基础（GitHub OAuth + 本地密码 + EdDSA JWT + refresh） | 构建与单测通过；golden 100%；Compose 可起；规格/ADR 入库 |
| M1 256 人风洞（首个可验收，含 M0） | 新 client 占位场景（高度场 + 128m chunk 合批 + InstancedMesh 占位角色 + 三档画质 + 动态分辨率）；game Room 60Hz 固定阶段；AOI 64m/128m；20Hz 近/10Hz 远 delta 快照 + 关键帧；WebTransport + 可靠流 + WS 回退；移动预测与和解；Go headless 压测客户端 256 并发 + Room 内模拟模式；pprof/stats | 每 Room ≤1 vCPU/≤256MB/≤40Mbps；256 模拟客户端同 Room 30 分钟稳定无崩溃/无内存增长；GTX 1050 medium 256 占位角色 ≥60fps、RTX 3060 high ≥60fps；三档性能 + 协议 golden + 24h soak 通过 |
| M2 联机核心闭环 | 账号端到端、`/api/servers`、登录→服务器列表→≤32 人调试房（旧 400m 图转新格式）→移动/碰撞/基础战斗（单把试作武器 + 服务器投射物）→基础死亡重生→Conquest 占点/票数/胜负→战绩上报/查询 | 8–16 真人（可混 headless）完整打完一局；Playwright E2E 全流程通过；Compose 集成测试通过；阶段门禁通过 |
| M3 战斗深度 | 5 兵种全装备/被动；47 武器 + 完整附件；投射物 + 狙击/DMR 重力下坠 + 延迟补偿；3 载具简化权威物理/刷新/维修/反制；大面积破坏（prefab 部件/坍塌/碎块）；完整医疗；8 人小队/队长信标/标记/重生规则；Conquest 全规则；首批人物/枪械/载具 JSON 模型数据接入（数据驱动渲染 + VAT 烘焙验证） | 各系统 E2E 全过；内容清单逐项验收；协议 golden 100%；阶段门禁通过 |
| M4 完整内容与 2km 新图 | 新图（2km 地形 / 1.5km 可玩、4–5 据点、出生区/载具点）；烘焙管线 + 程序化资源；完整人物/枪械/载具 JSON 模型数据（改形 + manifest）；完整音效集（CC0 优先 + 原版转换兜底 + manifest）；chunk 合批 + GPU instanced skinning VAT 角色/载具；三档画质/动态分辨率/调试叠加层；128v128（256）Room；语音（WebCodecs Opus + RNNoise + 服务端路由）；文字 All/Team/Squad；社交/设置/静音/说话指示；旧 400m 图保留 ≤32 调试房 | 256 人在 2km 新图稳定 30 分钟；三档 256 压力场景帧率达标；语音/文字/社交 E2E 通过；阶段门禁通过 |
| M5 上线硬化 | 256 全量压测与归档；安全硬化；可观测性（metrics/logs/pprof/stats）；4C8G 单机 Compose 部署演练（Caddy TCP + game UDP WebTransport 共享证书）；GitHub Actions release workflow + `v{version}` 打标；备份/恢复与运维手册 | 所有验收门禁通过；干净 4C8G 主机部署演练成功；256 并发 30 分钟报告归档；24h soak 通过；安全清单通过；发布 tagged |

### 9.2 每阶段统一验收标准

- 功能 E2E 场景全过且战绩入库一致。
- 协议 golden 向量 100% 通过。
- 256 模拟客户端同 Room 连续 30 分钟无崩溃/无持续内存增长；24 小时 soak 无崩溃、无明显内存泄漏。
- 每 Room CPU/内存/带宽不超预算（≤1 vCPU / ≤256MB / ≤40Mbps）。
- 客户端三档帧率达标（256 压力场景）：RTX 3060 high ≥60fps、GTX 1050 medium ≥60fps、核显 low ≥30fps。
- 渲染预算：draw calls <400、可见三角形 <600k、后处理 ≤2ms。

### 9.3 压测工具与环境

- **Go headless 协议客户端**：复用 shared 协议编解码，模拟登录鉴权/进房/移动/射击/占点，最多 256 并发同 Room，可本机/多机分布式。
- **服务器内模拟模式**：Room 内置 bot 不走网络，单独测仿真 CPU 成本。
- 指标采集：Go pprof + 内建 stats 端点/日志；输出并归档压测报告；指标含 p95/p99 帧时间、CPU/内存/带宽、消息丢失率、重连率。
- 基准环境：4C8G 单机 Docker Compose（api/game/mysql/caddy）；CI 跑 32 并发 smoke 性能门禁；发版前/里程碑验收手动触发 256 并发 30 分钟全量压测并归档。

### 9.4 新旧版本共存与发布

- `legacy/` 单机版保留在仓库、独立可运行、不参与新部署构建。
- 新服务独立 Docker Compose 部署：新 client 静态 + api + game + mysql + caddy。
- 沿用 GitHub Actions release workflow + 语义化版本 tag `v{version}`；首版接受短维护窗口，不做蓝绿/滚动升级。

## 10. 测试分层与 CI 门禁

- Go 单元测试：物理/规则/编码/协议 golden。
- TS 单元测试：VAT/地图烘焙/编解码对照/UI store。
- 协议 golden 兼容测试（shared 构造的向量）。
- Docker Compose 集成测试：真实 api + game + mysql 的登录/进房/战斗/结算。
- Playwright 浏览器 E2E（按 AGENTS.md：chromium `--remote-debugging-port 9222`）。
- 确定性回放测试（同种子同输入 ⇒ 同结果）。
- 32 并发性能 smoke 门禁。
- 全部分层进入 CI。

## 11. 风险与未决项

### 11.1 已知风险 / 需 PoC 验证

- `webtransport-go` / `quic-go` 为 v0.x 且 2026 年有内存耗尽类 CVE：需锁定配套版本、跟踪安全公告；M1 实测 256 连接 CPU/内存与跨浏览器互操作（含 Safari 26.4+）。
- WebCodecs Opus 跨端互通、端到端语音延迟与回声消除效果未实测（目标 ≤100–200ms）；RNNoise WASM 集成包体/CPU 需验证；M4 前完成 PoC。
- 256 人在 2km 新图上的三档帧率与 draw call 预算为估算目标，需 M1（占位）/M4（完整）实测；不达标则按既定降级顺序调整。
- 「全量 47 武器 + 完整附件 + 全兵种装备 + 破坏 + 医疗 + 语音」M3/M4 工作量大，数值初表来自 Wiki 可能有误/过期；平衡性需后续调参并标设计参数。
- BattleBit 官方未公开的数值（Conquest 初始票数/时限/掉票速率、建筑坍塌阈值、语音距离、部分护甲/伤害数值）均为本项目设计参数，非事实复刻。
- 本项目工程目标 256 人/局（128v128），BattleBit 线上实际最大 127v127（254 人）；房间人数可配置，规格按 256 上限验收。
- 原版模型解包转 JSON 并「适当调整」降低相似度，但不保证不构成衍生作品/版权侵权：原始模型/贴图/音频文件与解包工具不入库、不直接分发；改形需实质性（减面/重拓扑/重命名/换贴图/部件调整），并在 manifest 记录来源与改动；公开发布或商业化前需法务评估；若无法接受该风险，可回退 CC0/程序化模型。
- 音效采用「CC0 优先 + 无合适 CC0 时原版转换兜底」：原版音效经转换/处理并登记 manifest，原始音频与解包工具不入库；同样不保证免责，必要时回退 CC0/程序化 DSP。

### 11.2 尚未明确（wayfinder 雾区，后续票/里程碑处理）

- 掉线重连、局中加入/补位规则。
- 服务端可观测性选型（metrics/logs/告警栈）与运维流程细节。
- 观战/回放/录像功能。
- 后续浏览器地图编辑器与长期内容更新流程。
- 多节点部署细节：节点注册、Room 路由与容量调度（单机按 Room 扩展方向已定）。
- 离线训练场用新渲染器重建（后续里程碑）。
- 本地化、无障碍、手柄支持。
- 平衡性数值更新与长期运营流程。

## 12. 附录：决策来源与资料

| 来源 | 路径/链接 | 用途 |
| --- | --- | --- |
| 地图总览 | https://github.com/devcxl/battlebit/issues/39 | 终点、范围、已定决策索引 |
| Saltline 调研 | 分支 `research/saltline-render`：`docs/dev/research/saltline-render.md`（票 #40） | 程序化资源/渲染机制与许可边界 |
| BattleBit 事实基线 | 分支 `research/battlebit-facts`：`docs/dev/research/battlebit-facts.md`（票 #41） | 2.2.5 玩法事实与关键缺口 |
| 浏览器传输/语音调研 | 分支 `research/browser-net`：`docs/dev/research/browser-net.md`（票 #42） | WebTransport/WebCodecs/Go 库/带宽估算 |
| 旧单人代码盘点 | 分支 `research/legacy-assets`：`docs/dev/research/legacy-assets.md`（票 #43） | 旧资产复用边界与遗留风险 |
| 账号/持久化/部署 | 票 #44 | §8 |
| 服务器与同步 | 票 #45 | §3、§4 |
| 地图/碰撞/破坏 | 票 #46 | §6 |
| 客户端渲染 | 票 #47 | §5 |
| 玩法内容/语音规则 | 票 #48 | §7 |
| 语音实现 | 票 #49 | §7.9 |
| 里程碑与验收 | 票 #50 | §9、§10 |
