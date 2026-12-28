# 客户端完整配装 UI 与附件效果闭环（T19 / Issue #71）

- 关联规格：`docs/specs/battlebit-multiplayer-256.md` §7.1–7.2（兵种/47 武器/附件）、§5.1（React/3D 边界）、§9.1 M3
- 数据与服务器基础：`docs/dev/weapons.md`、`docs/dev/classes.md`、`docs/dev/combat.md`
- 协议：`docs/dev/protocol.md`（`LoadoutState` 字段 17 append-only `effectiveStats`）
- 服务端：`server/internal/combat/effective_stats.go`（有效参数线格式）、`server/internal/room/room_loadout.go`（`loadoutStateLocked` 填充）、`server/internal/protocol/loadout.go`
- 客户端：
  - `client/src/combat/effective-stats.ts`（`effectiveStats` 解析/序列化/差异对比/服务器权威覆盖）
  - `client/src/combat/weapons.ts`（9 大类别标签、`officialWeapons()` 47 把正式武器）
  - `client/src/ui/LoadoutPanel.tsx`（完整武器/附件浏览、槽位选择、非法阻止、有效参数展示）
  - `client/src/net/game-client.ts`（`loadout.effectiveStats` 应用、武器模型 id/音效/后坐参数服务器权威解析）
  - `client/src/ui/hud-model.ts`（HUD 准星/弹匣使用服务器有效参数）、`client/src/render/world-renderer.ts`（第一人称模型按生效武器自动切换）
  - `client/e2e/loadout.spec.ts`、`client/playwright.loadout.config.ts`

## 1. 配装 UI 流程

`LoadoutPanel` 登录后位于 `NetPanel` 内，进房前与入房后（重生前可改）均可用，全部选项来自 `shared/data/weapons.json` / `attachments.json` / `classes.json`，默认解锁无等级/货币/库存锁定：

1. **兵种**：5 兵种按钮（Assault/Medic/Engineer/Support/Recon），切换即加载该兵种默认配装并校验。
2. **槽位选择**：主武器下拉仅列该兵种武器池合法项；副武器仅手枪（全兵种通用）；装备/护甲仅该兵种选项。
3. **全部武器浏览**：`loadout-weapon-browser` 展示全部 47 把正式武器（numericId 100–146），支持 9 大类别筛选（`ar/carbine/pdw/smg/lsg/lmg/dmr/sniper/pistol`）与名称/id/类别搜索；每项标明类别、主/副槽、可用兵种与「默认解锁」。合法武器点击即装备（主武器或副武器槽）；不属于当前兵种武器池的武器禁用（`data-reason="weapon_not_allowed"`）并展示原因（如「不在 支援兵 武器池内」）。
4. **附件 UI**：按 7 个槽位（`optic/muzzle/underbarrel/magazine/stock/grip/laser`）展示全部 25 个附件：
   - 每个槽位保留合法项下拉（「无」表示卸下）与目录按钮（点击装备/更换，高亮已装备）；已选槽位提供「卸下」按钮。
   - 不兼容附件渲染为禁用按钮（`data-reason="attachment_not_compatible"`），并显示具体原因（不兼容武器/类别，列出适用类别/指定武器）；某些武器无该槽位合法附件时显示空槽位原因（如手枪无下挂/枪托/握把）。
   - 非法组合在 `validateAttachmentsForWeapon` / `validateLoadout` 层再次阻止并显示 `loadout-error`；合法改动即时写入 `localStorage`（`battlebit.loadout.v1`）并通过 `onChange` 通知 `NetPanel` 发送 `LoadoutRequest`。
5. **有效参数预览**：主/副武器均展示伤害、射速（RPM）、后坐（垂直/水平）、散布（腰射/开镜）、ADS、换弹、切枪、弹匣、备弹、初速、爆头倍率、护甲倍率、载具伤害、音效传播、衰减曲线与音效槽位；每个字段带 `data-testid="loadout-stat-<slot>-<field>"` 与 `data-value`，便于测试/E2E 精确断言。

## 2. 客户端/服务器数值一致性（服务器权威）

- 协议：`LoadoutState` append-only 追加字段 17 `effective_stats`（字符串，空值省略；旧 golden 向量字节不变），内容为 JSON：
  ```json
  {"primary":{"id":"m4a1","numericId":110,"name":"M4A1","category":"ar",...,"spread":{"hip":...,"ads":...},"recoil":{...},"falloff":[...]},"secondary":{...}}
  ```
  字段与 `shared/data/weapons.json` 的玩法参数同源（省略 `source/notes/allowedClasses/designParameters` 以保持可靠帧小于 4096B）。Go 类型 `combat.EffectiveStatsWeapon`/`EffectiveStats`，TS 类型 `EffectiveWeaponStats`/`EffectiveStatsPayload` 字段名逐一对应。
- 服务器：`Room.loadoutStateLocked` 对当前/待生效配装经 `classes.Catalog.Resolve` 得到 `EffectivePrimary/Secondary`（基础武器 + 附件 `add/mul` 按槽位顺序确定性叠加），序列化到 `EffectiveStats`；非法请求被拒时保留当前生效配装的有效参数并返回 `accepted=false/reason`。
- 客户端：`LoadoutPanel` 在本地用同源 `computeEffectiveWeapon` 计算预览；当 `serverState`（`NetPanel` 传入 10Hz 节流的 `debug.loadout`）与当前本地选择匹配且 `accepted=true` 时，优先展示 `effectiveStats` 并标记 `data-source="server"` / 「服务器权威」；若本地预览与服务器确认存在任何字段差异，以服务器数值为准展示并在 `loadout-effective-mismatch-*` 提示差异。未连接服务器或服务器尚未确认时展示本地预览（`data-source="local"` / 「本地预览」）。
- 战斗/HUD/模型闭环：
  - `GameSession.resolveWeaponByNumericId` / `getActiveWeaponConfig` 将 `LoadoutState.effectiveStats` 合并回客户端武器配置：本地开火后坐/音效槽位、HUD 准星散布与弹匣显示使用服务器有效参数（服务器仍权威裁决弹药/命中/伤害/射速/换弹/ADS/切枪）。
  - `GameSession.getLocalWeaponId` 依据服务器生效武器（`WeaponSwitched` 事件数字 id，缺省回退配装主武器）返回武器 id；`WorldRenderer` 每帧同步 `WeaponLayer.setWeaponId`，第一人称模型随主武器/切枪/重生切换（复用 T36 的 47 把武器 JSON 模型映射）。
  - `LoadoutPanel` 在服务器拒绝时显示 `loadout-server-rejection`（`NetPanel` 同时显示 `loadout-rejection`），绕过 UI 直接发送非法附件组合会被服务器以 `attachment_not_compatible` 等原因拒绝并审计。
  - 运行中 `LoadoutRequest` 接受后为待生效（下次重生应用），`LoadoutState` 返回 pending 的 `effectiveStats` 和 `applied=false`；进房握手或重生后应用并在服务器 `WeaponState`/第一人称模型/战斗反馈生效。

## 3. 测试

- 客户端 vitest：
  - `client/src/combat/effective-stats.test.ts`：服务器线格式解析/序列化、无效输入回退、本地与服务端修饰结果一致、服务器权威覆盖。
  - `client/src/ui/LoadoutPanel.test.tsx`：47 把武器枚举/9 类筛选/搜索/默认解锁、兵种武器池禁用原因、全部 25 附件按槽位与兼容性展示、非法附件禁用原因、装备/更换/卸下、全字段有效参数预览、服务器 `effectiveStats` 优先级与差异提示、服务器拒绝展示。
  - `client/src/net/game-client-loadout.test.ts`：服务器有效参数应用、47 把武器 `getLocalWeaponId` 切换、本地开火后坐/音效槽位随有效参数变化。
  - `client/src/protocol/protocol.test.ts`：`LoadoutState` 字段 17 往返与空值省略兼容。
- Go：
  - `internal/combat/effective_stats_test.go`：有效参数 JSON 与 `EffectiveWeapon` 一致、字段名与客户端约定一致。
  - `internal/room/room_weapons_test.go`：进房/待生效/被拒时 `LoadoutState.effectiveStats` 与有效武器一致。
  - `internal/game/weapons_test.go`：真实网关握手后 `LoadoutState.effectiveStats` 下发且与有效弹匣一致。
- 全量门禁：`cd server && go test ./... && go build ./...`；仓库根 `npm run typecheck && npm test -- run && npm run build`。

## 4. Playwright E2E（真实 Compose 栈）

默认 CI 与默认 `npm run test:e2e` 排除本长流程用例（`client/playwright.config.ts` 的 `testIgnore` 已加入 `loadout.spec.ts`）。运行方式：

```bash
# 1) 构建并启动隔离的真实 Compose 栈（如端口冲突可自定义端口；此处示例端口 8443）
cp .env.example /tmp/bb-t19.env
cat >> /tmp/bb-t19.env <<'EOF'
HTTPS_PORT=8443
HTTP_PORT=8080
WT_UDP_PORT=4434
CORS_ALLOWED_ORIGINS=https://localhost:8443,https://127.0.0.1:8443,https://localhost,http://localhost:5173
OAUTH_PUBLIC_URL=https://localhost:8443
OAUTH_REDIRECT_URIS=https://localhost:8443,https://127.0.0.1:8443,https://localhost
GAME_MATCH_DURATION_SECONDS=600
EOF
docker compose -p t19-loadout --env-file /tmp/bb-t19.env up -d --build

# 2) 本地 Chromium 运行 E2E
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium E2E_BASE_URL=https://localhost:8443 npm run test:e2e:loadout

# 3) 回收
docker compose -p t19-loadout --env-file /tmp/bb-t19.env down -v
```

用例 `client/e2e/loadout.spec.ts` 覆盖：

- 浏览器注册/登录 → 配装 UI 断言 47 把正式武器与 25 个附件全部可浏览且默认解锁；类别筛选（sniper 7 把）/搜索/切换 AK74 与 M4A1；不兼容附件（M4A1 + Sniper Scope、M200 + Extended Magazine）UI 禁用并显示原因。
- 跨槽位装备附件（red_dot/suppressor/extended_mag/laser_sight）→ 本地预览数值变化（弹匣 40、备弹 140、ADS/散射/初速倍率）。
- 进房后服务器握手应用配装与附件：客户端展示 `data-source="server"`，逐字段对比 `loadout-stat-primary-*` 与服务器 `LoadoutState.effectiveStats` 完全一致且无本地/服务器差异；第一人称模型 `weaponLayer` 模型名为 `m4a1`；HUD 准星间距/弹匣与有效参数一致；本地开火后坐增量、音效槽位（`weapon_fire_ar`）与有效配置一致。
- 运行中更换瞄具（red_dot→holo_sight）→ `LoadoutState` 接受但 `applied=false`（下次重生生效），服务器重算有效散布并驱动客户端展示；绕过 UI 发送非法附件组合被服务器拒绝（`attachment_not_compatible`）并在 UI 展示拒绝原因。
- 离开后切换 Recon + M200 + sniper_scope/suppressor/bipod/quick_mag/laser_sight 重新进房：模型切换为 `m200`、音效槽位 `weapon_fire_sniper`、HUD/有效参数随 M200 改变且客户端展示与服务器一致、后坐/散布/枪声变化可断言。
- 实测（本地真实 Compose 栈 + `/usr/bin/chromium`）：`PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium E2E_BASE_URL=https://localhost:8443 npm run test:e2e:loadout` 通过（1 passed，约 1.5 分钟）。

## 5. 后续/约束

- 服务器仍为唯一战斗权威；客户端有效参数仅用于 UI 预览、准星/HUD 与第一人称反馈，不预测弹药/命中/伤害。
- 附件 `audioSlot` 字段已随有效参数下发并用于本地/远端开火音效选择，当前 25 个附件数据未覆盖 `audioSlot`（消音器以 `soundSpread` 建模）；后续如新增音效槽附件只需更新 `shared/data/attachments.json`。
- 待 T20/T29/T30 等并行任务修改 `game-client`/`NetPanel`/协议时，保持 `effective-stats.ts` 与 `LoadoutPanel` 属性 `serverState` 接口即可最小冲突合入。
