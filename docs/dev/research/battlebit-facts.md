# BattleBit Remastered 玩法规格事实基线

> 调研票：#41（wayfinder 地图 #39）
> 检索日期：2026-12-28
> 用途：为复刻/原型设计提供带来源的事实基线。下文严格区分**已确认事实**（官方页面/官方公告/官方 Wiki/公开服务端 API）、**社区来源**（媒体、玩家测试、Steam 讨论）与**推断/未知**。

## 0. 版本与基线状态

| 项 | 结论 | 证据 |
| --- | --- | --- |
| 线上版本 | 公开服务器列表返回 `Build: "Production 2.2.5 Hotfix"` | 公开 API `https://publicapi.battlebit.cloud/Servers/GetServerList`（2026-12-28 访问） |
| Wiki 标注版本 | Update 2.2.4（2023-12-17 发布），与线上 2.2.5 Hotfix 存在版本号差异 | [Wiki 首页](https://battlebit.wiki.gg/)、[Update 2.2.4](https://battlebit.wiki.gg/wiki/Patch_Notes/Update_2.2.4) |
| 大型更新 3.0 "Operation Overhaul" | **截至 2026-12-28 未上线**，仍处于开发/试玩阶段；计划大改地图、兵种、武器、载具、音频、UI，并仅保留 Conquest 与 Domination 为官方模式 | [Dev Blog #2](https://joinbattlebit.com/operation-overhaul-dev-blog-2/)、[Dev Blog #3](https://joinbattlebit.com/operation-overhaul-dev-blog-3/)、[Dev Blog #4](https://joinbattlebit.com/operation-overhaul-dev-blog-4/)、[Wiki 3.0](https://battlebit.wiki.gg/wiki/Patch_Notes/Update_3.0_%22Operation_Overhaul%22) |
| 平台/发行 | Windows / Steam，Early Access 2023-06-15 上线；3 名开发者 SgtOkiDoki、Vilaskis、TheLiquidHorse | [Steam](https://store.steampowered.com/app/671860/BattleBit_Remastered/)、[Wikipedia](https://en.wikipedia.org/wiki/BattleBit_Remastered) |

> 说明：票面写的是 "128v128"，游戏实际官方最大规模为 **127 vs 127（254 人）**，不存在 128v128 官方模式。

---

## 1. 地图尺寸 / 布局特点与代表地图

### 已确认事实

- 官方 Wiki 当前列出 **22 张地图**，尺寸从 `0.5 × 0.5 km` 到 `2 × 2 km`；地图界面同时存在白天/黑夜版本。
  来源：[Wiki Maps](https://battlebit.wiki.gg/wiki/Maps)（最后编辑 2026 年前后，页面提示部分信息可能过时）
- 地图尺寸分级与线上服务器 API 的 `MapSize` / `MaxPlayers` 对应关系（官方服务器常见配置）：
  - `Tiny` = 8v8（16 人）
  - `Small` = 16v16（32 人）
  - `Medium` = 32v32（64 人）
  - `Big` = 64v64（128 人）
  - `Ultra` = 127v127（254 人）
  来源：[社区服务器托管指南](https://steamcommunity.com/sharedfiles/filedetails/?id=2990101396)（社区来源）、公开服务器 API 实测（`MapSize` + `MaxPlayers`，2026-12-28）
- 竞技地图的实际可玩区域通常小于地形总尺寸；例如官方 Dev Blog 说明 Operation Overhaul 的 Peaks 为 `2×2 km` 地形、Conquest 可玩区 `1×2 km`。
  来源：[Dev Blog #4](https://joinbattlebit.com/operation-overhaul-dev-blog-4/)
- 已上线地图清单与尺寸、支持模式（按 Wiki 表格）：

| 地图 | 尺寸 (km) | 环境/布局特点 | Wiki 列出模式 |
| --- | --- | --- | --- |
| Azagor | 1 × 0.5 | 沙漠小岛 + 小镇 | Conquest / Domination / Frontline / Rush |
| Basra | 2 × 2 | 太平洋岛屿城市，南北分区（军事区/旅游区） | Conquest |
| Construction | 0.5 × 0.5 | 海岸工业工地，对称布局 | Inf. Conquest / Domination |
| District | 1 × 1 | 多雨丘陵、工厂与军事工事 | Conquest / Domination / Frontline / Rush |
| Dusty Dew | 2 × 1 | 干旱山地峡谷 + 高层城市 | Conquest / Domination |
| Eduardovo | 2 × 2 | 东欧森林乡村、农场与废弃工厂 | Conquest / Domination |
| Frugis | 1 × 0.5 | 西欧小街小巷、三层建筑、弯路 | Conquest / Inf. Conquest / Domination / CTF |
| Isle | 2 × 2 | 北极圈岛屿，雷达站，双方航母基地 | Conquest / Domination |
| Kodiak | 1 × 1 | 阿拉斯加城镇：电站、避难所、港口 | Conquest / Domination |
| Lonovo | 1 × 1 | 夜间城市与大型铁路货场 | Conquest |
| Multu Islands | 2 × 2 | 小岛链 + 设防军事基地 | Conquest |
| Namak | 0.5 × 0.5 | 高密度高层城市（东京风格） | Domination |
| Oil Dunes | 2 × 2 | 平坦沙漠油田 | Domination |
| Outskirts | 1 × 1 | 东欧工业区与铁路货场 | Conquest |
| River | 1 × 1 | 河岸集装箱港口 | Conquest / Domination |
| Salhan | 1 × 0.5 | 沙漠山谷：炼油厂 + 小镇 | Conquest / Inf. Conquest / Domination / Rush |
| Sandy Sunset | 2 × 2 | 沙漠山丘/峡谷包围的城镇，一条主路 | Conquest / Inf. Conquest / Frontline / Rush |
| Tensa Town | 1 × 1 | 美国郊区窄街与低层住宅 | Conquest / Frontline / Domination |
| Valley | 2 × 2 | 欧洲核电站 + 风力发电机 + 显著山丘 | Conquest / Domination / Rush |
| Wakistan | 2 × 1 | 宽阔山谷与连接两侧峭壁的长桥（山桥战代表图） | Conquest / Inf. Conquest / Domination |
| Wine Paradise | 2 × 2 | 海滨村庄、乡村田园与葡萄园 | Conquest |
| ZalfiBay | 2 × 2 | 中东沙漠山丘/峡谷中的主城 | Conquest / Inf. Conquest / Frontline / Domination / Invasion / CTF |

- 代表地图布局特点（都市传说级常识，来源为 Wiki 描述/媒体）：
  - **Valley**：核电站 + 风电，Conquest 常围绕 A/C/F 核电厂近中距离与 B/D/E 开阔风电区两线作战（3.0 重做目标）。
  - **Wakistan**：长桥与两侧山体，桥战为核心；3.0 重做将把 C 点设为唯一中心点并加入可完全破坏的隔离墙（未上线）。
  - **Isle**：航母作为双方出生基地，需跨海/载具投送。
  - **Frugis / Tensa Town / Namak**：城市巷战，建筑可进入与可破坏掩体密集。
  - **Construction / Namak**：`0.5×0.5 km` 小图，用于小规模/步兵模式。
  来源：[Wiki Maps](https://battlebit.wiki.gg/wiki/Maps)、[Dev Blog #4](https://joinbattlebit.com/operation-overhaul-dev-blog-4/)、[GGRecon 地图列表](https://www.ggrecon.com/guides/battlebit-remastered-maps/)（2023-07-04）

### 推断 / 未知

- **推断**：Wiki 尺寸为地形总尺寸而非可玩边界；同图不同模式（如 32v32、64v64、127v127）会使用裁剪版布局或独立布局（Patch 1.8.1 提到 Eduardovo CONQ 32v32 独立布局，Patch 1.5 提到 Sandy Sunset 32v32 独立布局）。来源：[Wiki Patch Notes](https://battlebit.wiki.gg/wiki/Patch_Notes)
- **未知**：每张地图的具体可玩区精确尺寸、据点数量与坐标、攻守双方出生区边界，官方未统一公布。
- **未来变化（未上线）**：3.0 计划新增 Mesa、Aftermath、Peaks，重做 Construction、Eduardovo、Frugis、Isle、Lonovo、River、Salhan、Sandy Sunset、Valley、Wakistan；每局随机时间/天气；官方模式仅保留 Conquest / Domination，Conquest/Domination 取消 64v64 官方规模，仅 127v127 + 社区服 32v32。来源：[Dev Blog #3](https://joinbattlebit.com/operation-overhaul-dev-blog-3/)、[Dev Blog #4](https://joinbattlebit.com/operation-overhaul-dev-blog-4/)、[Wiki Maps](https://battlebit.wiki.gg/wiki/Maps)

---

## 2. 兵种列表（数量、定位、装备差异）

### 已确认事实

- Wiki 声明共有 **6 个兵种**：Squad Leader、Assault、Medic、Engineer、Support、Recon；但 **Squad Leader 兵种自 2.1.4（2023-09-17）起被禁用**，原因是"尚未在兵种系统中找到合适位置"。**小队队长身份不受影响**：任何兵种的玩家只要是小队队长，仍可标记目标、放置重生信标、与其他队长语音通话。
  来源：[Wiki Classes](https://battlebit.wiki.gg/wiki/Classes)、[Update 2.1.4](https://battlebit.wiki.gg/wiki/Patch_Notes/Update_2.1.4)、[Steam Update 2.1.4](https://store.steampowered.com/news/app/671860/view/6816816781633585483)
- 玩家必须在小队中才能选择兵种；官方服务器上兵种人数限制实际等同于小队人数（即不会因全局人数卡兵种），仅 Squad Leader 槽位特殊（只属于队长）。
- 各兵种定位与装备差异（当前线上）：

| 兵种 | 定位 | 默认主武器 | 可用主武器类别 | 独特装备/能力 | 护甲/背包特点 |
| --- | --- | --- | --- | --- | --- |
| Assault | 全能突击、破楼、正面交战 | M4A1 | Assault Rifles、DMR、SMG、PDW、Battle Rifles、Carbines（Wiki 标 28 把） | 枪械操控强化（换弹 +25%、近距瞄具 ADS +20%、切枪 +25%）；Sledge Hammer、Grappling Hook、Small Ammo Kit（仅补子弹/绷带）；**唯一可用 Riot Shield** | 默认 Heavy 甲，可选 Medium/Light；Light/Normal 背包 |
| Medic | 战场治疗、快速救援、拖人 | MP7 | Assault Rifles、SMG、PDW、Carbines（24 把） | 绷带 20 个（其他兵种 6 个左右），使用速度翻倍；**唯一拥有 Medic Kit**（无限次治疗自己/队友，可放置供队友缓慢自愈） | 默认 Standard 甲，可选 Light/Ranger/Heavy（Heavy 高等级解锁）；Normal/Heavy 背包 |
| Engineer | 反载具、修载具、爆破 | 依兵种配装 | Assault Rifles、SMG、PDW、Carbines、DMR（29 把；无 LMG/LSG/Sniper） | **独占 RPG-7（HEAT/FRAG/TANDEM）、反载具手雷、Repair Tool**；可换爆炸物；**可穿无甲**换取极快瞄准速度 | Standard/Light/Heavy 或无甲；Light/Normal/Heavy 背包 |
| Support | 压制火力、补给、筑垒 | 依配装 | **仅 Light Support Guns / LMGs（4 把）** | **唯一 Heavy Ammo Kit**（可补爆炸物/投掷物）；**唯一 Large Hesco Wall**；放置即建成、修复更快；额外 1 颗手雷 | Standard/Heavy/Exo（超重甲）；Big/Heavy 背包；唯一不能不戴头盔的兵种 |
| Recon | 远程侦察、狙击、定点清除 | 依配装 | **仅 Sniper Rifles / DMR（11 把）** | Air Drone（可挂爆炸物）、MDX-201 假狙击镜反光、Grappling Hook；狙击枪远距离增伤、对轻/重载具可造成极低伤害 | 默认 Light 甲，可选 Normal/Ranger；**不能戴头盔，只能戴帽子**；四种背包均可 |

  来源：[Wiki Classes](https://battlebit.wiki.gg/wiki/Classes)（最后编辑 2026-04-27）
- 武器/装备类别限制：副武器所有兵种通用；Bandage 所有兵种可用（Wiki 数量：Assault/Support/Engineer 6、Recon 5、Medic 20；Squad Leader 原为 N/A）。
  来源：[Wiki Gadgets](https://battlebit.wiki.gg/wiki/Gadgets)、[Wiki Bandage](https://battlebit.wiki.gg/wiki/Bandage)
- 2.2.4（2023-12-17）加入 **Squad 类型选择**：初始可选 Assault、Sniper、Engineer 三种小队类型；另有 Tank、Helicopter 载具小队。小队类型显示在记分板、小队列表和小队内。
  来源：[Update 2.2.4](https://battlebit.wiki.gg/wiki/Patch_Notes/Update_2.2.4)

### 推断 / 未知

- **推断**：线上实际可选兵种为 **5 个**（Assault/Medic/Engineer/Support/Recon）+ 小队队长职责；Wiki 顶部仍写"6 个兵种"包含已禁用的 Squad Leader 兵种，存在表述冲突。
- **未知**：官方未公开每个兵种的基础生命值、护甲减伤公式、兵种切换冷却等精确数值（护甲/生命值只在 3.0 开发博客中给出计划值）。
- **未来变化（未上线）**：Operation Overhaul 计划重做兵种武器池、生命值（Assault 100 / Medic 100 / Support 125 / Engineer 100 / Recon 90）与独特被动（如 Medic 拖人/救援更快、Engineer 进载具换座更快、Recon 标记更久等）。来源：[Dev Blog #2](https://joinbattlebit.com/operation-overhaul-dev-blog-2/)

---

## 3. 武器类别与代表武器、公开武器参数

### 已确认事实

- 当前 Wiki 列出 **47 把武器**，武器类别包括：
  - Assault Rifles / Automatic Rifles
  - Carbines
  - Personal Defense Weapons（PDW）
  - Submachine Guns（SMG）
  - Light Support Guns（LSG）
  - Light Machine Guns（LMG）
  - Designated Marksman Rifles（DMR）
  - Sniper Rifles
  - Pistols（副武器）
  来源：[Wiki Weapons](https://battlebit.wiki.gg/wiki/Weapons)
- 公开的武器参数维度（Loadout 界面与 Wiki 均展示）：Damage、Light Armor Damage、Heavy Armor Damage、Vertical/Horizontal Recoil、First Shot Kick、Velocity（子弹速度）、Accuracy、Fire Rate、Sound Spread、Muzzle Flash Scale、Control、ADS Time、Running Speed、Reload Time、Draw Speed、弹匣容量、射击模式等；所有武器可装附件（枪口、瞄具、下挂、弹匣等）改变性能。
  来源：[Wiki Weapons](https://battlebit.wiki.gg/wiki/Weapons)
- 伤害机制（已确认）：
  - 子弹先扣护甲/头盔耐久，溢出伤害穿透到本体。
  - 对直升机、ATV、船、运输车使用 **L-Armor Damage**；对 APC、坦克使用 **H-Armor Damage**（仅侦察狙击枪有极低 H-Armor 伤害，其他兵种需爆炸物）。
  - 爆头倍率：SMG 与大部分手枪 **×1.2**（大口径手枪除外）；所有狙击枪 **×1.9**；其他武器 **×1.5**。
  - DMR 几乎无距离衰减；狙击枪远距离伤害上升（部分可远距离一枪躯干击杀，Wiki 称需 >800m）。
  - 换弹分普通换弹（保留旧弹匣）与战术换弹（直接丢弹匣，更快）；弹匣可在地上拾取/被 Ammo Kit 补充；按 P 可合并部分弹匣。
  来源：[Wiki Weapons](https://battlebit.wiki.gg/wiki/Weapons)、[Wiki Classes](https://battlebit.wiki.gg/wiki/Classes)
- 代表性武器公开参数（Wiki 当前数据，线上 2.2.5 可能仍有微调）：

| 武器 | 类别 | 解锁等级 | 伤害 | 射速 | 子弹速度 | 弹匣 | 换弹 | ADS | 备注 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| M4A1 | Assault Rifle | 0 | 30 | 700 rpm | 700 | 30 | 3.79s | 0.24s | 轻甲伤害 5，三连发/全自动/半自动；2.2.2 加强换弹与后坐 |
| AK74 | Assault Rifle | 0 | 32 | — | — | — | — | — | 与 M4A1 并列初始步枪，Wiki 伤害表 32 |
| MP7 | SMG | 0（Medic/Engineer） | 25 | — | — | — | — | — | Medic 默认枪 |
| M200 | Sniper Rifle | 100 | 70 | 栓动 | 1400 | 7 | 3.73s | 0.34s | 轻甲 15 / 重甲 5，最高初速代表 |
| Desert Eagle | Pistol | 100 | 72 | — | — | — | — | — | 大口径副武器代表 |

  来源：[Wiki M4A1](https://battlebit.wiki.gg/wiki/M4A1)、[Wiki M200](https://battlebit.wiki.gg/wiki/M200)、[Wiki Weapons](https://battlebit.wiki.gg/wiki/Weapons)
- 武器类别代表：AR（M4A1、AK74、AK15、SCAR-H、AUG A3、FAMAS、ACR、FAL、AK5C）、狙击（SSG 69、SV-98、L96、REM700、M200、MSR）、SMG（MP7、UMP-45、Vector、PP19 等）、LMG/轻支援（M249 等）、DMR（SVD、M110 等）、手枪（Glock 18、USP、Desert Eagle、Rsh12 等）。
  来源：[Wiki Automatic Rifles](https://battlebit.wiki.gg/wiki/Automatic_Rifles)、[Wiki Sniper Rifles](https://battlebit.wiki.gg/wiki/Sniper_Rifles)、[Wiki Weapons](https://battlebit.wiki.gg/wiki/Weapons)

### 推断 / 未知

- **未知/未公开**：完整 47 把武器逐项数值以游戏内 Loadout 与 Wiki 单页为准，Wiki 表格部分数值来自玩家整理，可能存在过期；官方未提供机器可读的平衡数值表。
- **推断**：Battle Rifles 在 Classes 页面出现，但当前主武器类别列表未单列，可能归类在 Assault Rifles 或为 3.0 准备的新类别；3.0 开发博客明确将加入 "BRs" 交战距离区间。
- **未来变化（未上线）**：3.0 将重做武器交战距离（SMG/PDW 0-35m、Carbine/AR 35-70m、BR 70-100m、DMR/Sniper 100-300m+）、后坐力恢复/平滑、附件全面重平衡、弹药合并逻辑等。来源：[Dev Blog #2](https://joinbattlebit.com/operation-overhaul-dev-blog-2/)

---

## 4. 载具类型与操作 / 座位

### 已确认事实（Wiki Vehicles，最后编辑 2026 前后）

| 类别 | 载具 | 座位 | 武装/特点 | 阵营 |
| --- | --- | --- | --- | --- |
| 运输（陆） | HUMVEE / Gas Tiger | 6 | 无武装，后两座露天朝后 | 美 / 俄 |
| 运输（陆） | HUMVEE M2 Browning / Gas Tiger M2 Browning | 5 | 车顶机枪 | 美 / 俄 |
| 运输（陆） | HUMVEE 7M / Gas Tiger 7M | 4 | 车顶自动炮 + 热成像 | 美 / 俄 |
| 运输（陆） | Quad Bike | 2 | 四轮摩托，双方通用 | 双方 |
| 主战坦克 | M1 ABRAMS / T90A | 3 | 105mm / 125mm 滑膛炮，可发射 APFSDS 与 HE；同轴机枪 + 车顶机枪；车长有热成像、可标点但无武器 | 美 / 俄 |
| 水上 | PWC | 2 | 水上摩托 | 双方 |
| 水上 | RHIB | 5 | 前置 M134 机枪 | 双方 |
| 水上 | RCB90 | 9 | 攻击艇 + 自动炮（Wiki 标 TBA 细节） | 双方 |
| APC | LAV-25A1 / BTR-82 | 9 | 两栖运输车，25mm / 30mm 自动炮由驾驶员操作 | 美 / 俄 |
| 直升机 | BlackHawk / KA60 | 12 | 运输直升机，两侧 2×M134 机枪（座位 3、4 可用），无驾驶武装 | 美 / 俄 |
| 直升机 | LittleBirdMilitaryArmed / HermitMilitaryArmed | 2 | 机头双联 M134，由飞行员使用 | 美 / 俄 |
| 直升机 | LittleBirdMilitary / HermitMilitary | 8 | 无武装轻型运输 | 美 / 俄 |
| 直升机 | LittleBirdPolice / HermitPolice | 6 | 无武装，部分地图刷新 | 美 / 俄 |
| 直升机 | LittleBirdLux / HermitLux | 4 | 无武装，部分地图刷新 | 美 / 俄 |

来源：[Wiki Vehicles](https://battlebit.wiki.gg/wiki/Vehicles)

- 直升机刷新时间：无武装基地 3 分钟 / 未被争夺据点 2 分钟；有武装基地 5 分钟 / 据点 3 分钟。
  来源：[Wiki Vehicles](https://battlebit.wiki.gg/wiki/Vehicles)
- 操作与座位（社区/官方 Wiki 控制说明）：
  - 上/下车默认 `F`；载具内切换座位默认 `F1`–`F8`（F1 通常为驾驶位），可在键位设置改绑。
  - 直升机：`E` 启动引擎，`W/S` 上升/下降，`A/D` 偏航，鼠标控制俯仰/横滚；`Q` 放绳（供乘员索降），`C` 切换下视镜头，右键自由观察。
  - 车灯 `L`；坦克/APC 开火后补给冷却重置为 60 秒（防止边补边打）。
  - 回己方基地维修站可修理载具，驾驶员/飞行员同车即可回血，不必下车。
  来源：[Wiki How to play](https://battlebit.wiki.gg/wiki/How_to_play_guide_for_BattleBit_Remastered)、[Steam 换座讨论](https://steamcommunity.com/app/671860/discussions/4/6717729343881984745/)、[直升机操作指南](https://sgg.saffronmilk.net/804/battlebit-remastered-how-to-fly-a-helicopter/)（社区来源，2023-08-10）、[Wiki Patch Notes](https://battlebit.wiki.gg/wiki/Patch_Notes)（2.0.0 条目）

### 推断 / 未知

- **社区来源**：运输载具（如 Humvee/LAV）内有玩家时可作为全队重生点；空车停在安全区边缘也能被使用，但离开安全区后需有人驾驶。来源：[GameRant](https://gamerant.com/battlebit-remastered-guide-place-spawn-points/)（2023-06-25）。属玩法技巧，未在官方补丁中直接确认。
- **未知**：各载具精确血量、装甲减伤、炮塔转速、弹药携带量、维修速度、每张地图具体载具刷新点与数量。
- **未来变化（未上线）**：3.0 将重做载具模型与物理（更宽转弯半径、更重手感），具体数值未公布。来源：[Dev Blog #2](https://joinbattlebit.com/operation-overhaul-dev-blog-2/)

---

## 5. 破坏机制（可破坏对象、程度、恢复）

### 已确认事实

- Steam 官方描述：**near-fully destructible maps**，可"拆墙、使建筑坍塌"，带动态 **levolution** 效果。官方启动博客列出可破坏对象范围：**树木、建筑、塔、平台**等；并强调即使最破坏性的对局仍保留足够硬掩体。
  来源：[Steam 商店页](https://store.steampowered.com/app/671860/BattleBit_Remastered/)、[Launch Blog](https://store.steampowered.com/news/posts/?appids=671860&enddate=1686861111&feed=steam_community_announcements)（2023-06-15）
- 破坏粒度：
  - 墙体按砖块/分段可破坏，砖块会随破坏掉落（1.8.1/2.0.2 修复"墙破坏后砖块不生成"）；玩家可用 **Sledge Hammer** 快速整面破墙，用 **Pickaxe** 精确敲掉单块砖/制造射击孔，并可选择性破坏地形。
  - **C4**（可粘附、远程引爆，对建筑/环境伤害高，最大同时放置 6 个，死亡时清除）、**RPG-7**（HEAT/FRAG/TANDEM）、**坦克/APC 炮弹**、**手雷**等均可破坏墙体/围栏/建筑；1.8.1 后 C4 数量限制 6，地雷/阔剑 4。
  - 建筑会整体**坍塌成废墟/瓦砾堆**；坍塌判定的具体血量阈值官方未公开。社区实测/回答称：建筑血量由墙体及其门窗、管道、楼梯等附属部件组成，墙体只要受损就计为"已破坏"，因此用狙击手锤/工具逐段敲一下也可能触发坍塌；阈值百分比未公开。来源：[Gaming StackExchange 回答](https://gaming.stackexchange.com/questions/403572/what-causes-buildings-to-collapse-in-battlebit-remastered)（问题 2023-07-14，回答 2026-10-04，社区来源，非官方）
- 可恢复/可重建部分：
  - **玩家建造的工事**（Barrier、Sandbag、Sandbag Window、Hesco Cube、Support 独占 Large Hesco Wall）可被武器/爆炸/载具撞击破坏；受损后其他玩家可对着工事按住 `F` 继续建造修复（社区确认；Support 首次放置即建成且修复更快）。
  - 1.8.1 加入"放置墙壁半人身位间距"防穿模；2.0.2 载具可撞毁/损伤 Hesco 墙与铁丝网。
  来源：[Wiki Classes](https://battlebit.wiki.gg/wiki/Classes)、[Slyther Games 建造指南](https://www.slythergames.com/2023/07/13/battlebit-remastered-how-to-build/)（2023-07-13，社区来源）、[Steam 讨论](https://steamcommunity.com/app/671860/discussions/4/7318962605495146898/)、[Wiki Patch Notes](https://battlebit.wiki.gg/wiki/Patch_Notes)

### 推断 / 未知

- **推断**：永久地图建筑在单局内**不会自动恢复/重建**，坍塌或破墙效果持续到对局结束；依据为官方"every action leaves a lasting impact"描述及对局内无重建建筑机制。开新一局地图重置。
- **未知**：建筑坍塌的精确血量百分比、不同建筑材质的耐久与爆炸伤害表、地形破坏（Pickaxe）是否可用于所有地表或仅部分体素、载具残骸/工事清理时间。
- **未来变化（未上线）**：3.0 展示 Wakistan 新隔离墙可完全破坏，且爆炸方向/位置决定墙体坍塌方式；并非当前线上版本。来源：[Dev Blog #4](https://joinbattlebit.com/operation-overhaul-dev-blog-4/)

---

## 6. Conquest 规则：据点、票数、时限、胜负

### 已确认事实

- 模式定位：Conquest 为大规模模式，**允许全部载具、大图、以占领据点（flags/objectives）为核心**；Infantry Conquest 仅允许运输载具；Domination 无载具、小图。
  来源：[Wiki Game Modes](https://battlebit.wiki.gg/wiki/Game_Modes)、[Wiki How to play](https://battlebit.wiki.gg/wiki/How_to_play_guide_for_BattleBit_Remastered)
- 占点与重生：
  - 玩家进入据点范围积累占领；据点被敌方进入占领区时会触发 **spawn lock**（敌方不能再在该据点重生），1.8.1 曾缩小占领区尺寸以强化攻防（原尺寸的 50%/75%）。
  - 玩家在己方控制据点、基地/安全区、小队成员、队长信标等处重生。
  来源：[Wiki Patch Notes](https://battlebit.wiki.gg/wiki/Patch_Notes)（1.8.1）
- 票数（tickets）：
  - 队伍共享票数；玩家倒下后若流血死亡/放弃重生，消耗 1 张票；被救起则不消耗（社区来源与 1.8.1 补丁说明可交叉印证）。
  - **Ticket bleed**：当一队控制据点数量多于对方时，少据点一方按固定速率持续掉票，差距越大掉票越快；控制全部据点并不立即结束（需票数耗尽/时间到）。
  - Domination 在 1.8.1 后"救起玩家不再返还票"；Conquest 未见同等说明。
  来源：[Steam 讨论：票数机制](https://steamcommunity.com/app/671860/discussions/4/3805027864680297831/)（2023-07-05，社区来源）、[Wiki Patch Notes](https://battlebit.wiki.gg/wiki/Patch_Notes)（1.8.1）
- 胜负：一方票数归零即失败；若回合时间耗尽，票数较多一方获胜。地图/模式由对局结束时的投票决定（2.1.4 后按票数概率加权、不保证最高票；不投票不计为 Random；不会连续同一模式）。
  来源：[Wikipedia](https://en.wikipedia.org/wiki/BattleBit_Remastered)、[TheGamer](https://www.thegamer.com/battlebit-remastered-every-game-mode-ranked/)（2023-08-18）、[Update 2.1.4](https://battlebit.wiki.gg/wiki/Patch_Notes/Update_2.1.4)

### 推断 / 未知

- **未知（关键缺口）**：官方 Wiki 与公告**未公布**标准 Conquest 的初始票数、每分钟 bleed 速率、默认回合时限。不同地图/规模/server 可配置票数（例如 3.0 博客提到社区服 "WAKISTAN 24/7 – 10,000 TICKETS"；Twitch Rivals 活动 2023-08-09 曾设"每张地图最多 45 分钟"，但属赛事配置，不能当作普通匹配默认值）。
  来源：[Dev Blog #4](https://joinbattlebit.com/operation-overhaul-dev-blog-4/)、[Steam Twitch Rivals 公告](https://store.steampowered.com/news/posts/?appgroupname=BattleBit&appids=671860&enddate=1696207900&feed=steam_community_announcements)（2023-08-09）
- **推断**：社区统计平均一局约 30 分钟；实际比赛通常在票数耗尽时结束，超时判定较少触发。来源：[BattleBit Walrus 评测](https://battlebit-walrus.vercel.app/)（2024-11-19，社区来源）。
- **推断**：Conquest 中被救起/未流血死亡的玩家不扣票，与 Battlefield 式票数逻辑一致；精确扣票时机（倒地瞬间 vs 流血死亡/放弃）社区说法有分歧（一说倒地即扣、救起返还；一说流血结束才扣），需以实测为准。
- **注意**：票面要求的"时限"在官方资料中没有可靠数字，复刻时可自行定义并在文档标注为设计选择而非事实。

---

## 7. 重生与小队系统（小队人数、队长、小队重生点）

### 已确认事实

- 小队规模：普通小队最多 **8 人**；**Clan Squad 最多 12 人**（需同公会/Clan）。127 人一队理论上最多约 15 个 8 人小队。
  来源：[Launch Blog](https://store.steampowered.com/news/posts/?appids=671860&enddate=1686861111&feed=steam_community_announcements)（2023-06-15）、[GGRecon 队伍规模](https://www.ggrecon.com/guides/battlebit-remastered-team-squad-party-size/)（2023-07-05）、[Wiki Clan](https://battlebit.wiki.gg/wiki/Clan)
- 小队队长（Squad Leader）：
  - 自 2.1.4 起不再是可选兵种，但**身份保留**；每个小队一名队长（小队 owner）。
  - 能力：标记目标（默认鼠标中键 ping），小队成员在标记点占点/击杀可获额外小队点数；使用小队点数建造工事、呼叫补给、放置**重生信标（Rally Point / Spawn Beacon / FOB）**；`N` 键与其他小队队长语音。
  来源：[Wiki Classes](https://battlebit.wiki.gg/wiki/Classes)、[Wiki How to play](https://battlebit.wiki.gg/wiki/How_to_play_guide_for_BattleBit_Remastered)、[Update 2.1.4](https://battlebit.wiki.gg/wiki/Patch_Notes/Update_2.1.4)
- 小队重生点（信标）：
  - 仅队长可放置；社区来源称消耗 **200 squad points**、只能放在实体地面、同一小队同时只能存在 1 个；会持续发出无线电静电噪音暴露位置；可被枪械/爆炸快速摧毁；被摧毁后有冷却时间才能再放。
  - 玩家可在小队友、队长信标、己方据点、基地重生；也可在载具内重生（见载具节社区说明）。
  来源：[Gameranx 重生信标](https://gameranx.com/features/id/470832/article/battlebit-remastered-how-to-effectively-set-up-respawn-beacons/)（2023-07-13）、[GameRant 放置重生点](https://gamerant.com/battlebit-remastered-guide-place-spawn-points/)（2023-06-25）、[Steam 讨论](https://steamcommunity.com/app/671860/discussions/4/6717729343878279719/)（2023-06-16）
- 倒地/重生/治疗：
  - 血量归零进入**倒地（downed）**状态，有流血倒计时；可被队友拖拽（默认 `F`）并用 Bandage 救起；按住 `SPACE` 可加快放弃/死亡；所有兵种都能救人/止血，Medic 使用速度更快且携带 20 绷带。
  - 2.0.0 后 Bandage 可自我治疗 +40 HP（即使正在流血）；Medic Kit 是唯一能给他人/自己持续回满血的装备。
  - 1.8.1 限制可放置装备数量：C4 最多 6（死亡清除）、地雷/Claymore 最多 4；1.9.3 后开局前在玩家身上重生不奖励分数。
  来源：[Wiki Bandage](https://battlebit.wiki.gg/wiki/Bandage)、[Wiki Patch Notes](https://battlebit.wiki.gg/wiki/Patch_Notes)（2.0.0、1.8.1、1.9.3）、[Wikipedia](https://en.wikipedia.org/wiki/BattleBit_Remastered)、[GGRecon 拖拽](https://www.ggrecon.com/guides/battlebit-remastered-drag-teammates/)（2023-07-05）
- 2.2.4 新 Squad 系统：回合开始可选择小队类型 Assault / Sniper / Engineer；另有 Tank、Helicopter 载具小队；小队类型显示在记分板与小队 UI。
  来源：[Update 2.2.4](https://battlebit.wiki.gg/wiki/Patch_Notes/Update_2.2.4)

### 推断 / 未知

- **冲突/需注意**：Bandage 自我治疗数值，Wiki Gadgets 表写 50HP，Wiki Bandage 页与 2.0.0 补丁说明写 40HP；以官方补丁说明 +40 HP 为准，Wiki 表可能未更新/笔误。
- **未知**：Squad Points 的精确获得规则、各类工事与信标当前 2.2.5 的实际点数花费（社区 2023 数据：Barrier/Sandbag 10、Hesco Cube 25、Large Hesco 40、信标 200）、信标被毁后的冷却秒数、小队人数上限在 2.2.5 是否仍为 8/12。
- **未来变化（未上线）**：3.0 计划将 Squad Points 改为个人 **Field Points**（全队/个人而非小队共享），并允许在争夺中的据点内重生到队友身上（当前为争夺区重生锁定），具体规则仍在迭代。来源：[Dev Blog #2](https://joinbattlebit.com/operation-overhaul-dev-blog-2/)

---

## 8. 近距离语音与文字聊天

### 已确认事实

- 语音聊天三种频道（官方启动博客 + Wiki/攻略）：
  - **Local / Proximity（近距离）**：默认 `V` 按住说话；按距离衰减，**敌我双方都能听到**，倒地时也可说话。
  - **Squad（小队）**：默认 `B` 按住（部分攻略显示 `P`，键位可改），仅小队成员可听。
  - **Squad Leaders（队长）**：默认 `N`，仅本队队长之间通话，用于跨小队协调。
  - 另有 "Death Microphone / 死后麦克风" 选项（倒地时自动进入本地语音），可在 Audio 设置开关；Opt-In Voice Chat 可整体关闭。
  来源：[Launch Blog](https://store.steampowered.com/news/posts/?appids=671860&enddate=1686861111&feed=steam_community_announcements)（2023-06-15）、[Wiki How to play](https://battlebit.wiki.gg/wiki/How_to_play_guide_for_BattleBit_Remastered)、[ItemLevel 语音指南](https://itemlevel.net/battlebit-remastered-voice-chat-explained-how-to-change-use-push-to-talk/)（2023-07-05）、[TechKuda 键位](https://www.techkuda.com/article/battlebit-remastered-keyboard-controls)（2023-07-08）
- 文字聊天频道（官方启动博客）：**All（跨队可见）**、**Team Only**、**Squad**；默认键位社区整理为 `Y` All、`U` Team、`I` Squad；`Home` 打开社交面板（好友/组队/邀请）。
  来源：[Launch Blog](https://store.steampowered.com/news/posts/?appids=671860&enddate=1686861111&feed=steam_community_announcements)、[TechKuda](https://www.techkuda.com/article/battlebit-remastered-keyboard-controls)
- 隐私/合规：1.31 补丁说明称仅在用户 opt-in 后收集游戏内语音（Local/Squad/Leader 语音频道），可随时退出；加入服务器时游戏会自动弹出作弊/仇恨言论警告。
  来源：[Wiki Patch Notes](https://battlebit.wiki.gg/wiki/Patch_Notes)（1.31）、[Wikipedia](https://en.wikipedia.org/wiki/BattleBit_Remastered)

### 推断 / 未知

- **未知**：Proximity 语音的精确最大距离。社区常见说法约 **25 米**，但无官方数值。来源：[Steam 讨论](https://steamcommunity.com/app/671860/discussions/4/3805027459312067179/)（2023-06-28 起，玩家转述 Reddit）。
- **推断**：语音衰减为距离函数，实际还受地图/环境音/设置影响；官方未公开衰减曲线。
- **冲突**：小队语音默认键在不同攻略中为 `B`（Wiki/ItemLevel）或 `P`（TechKuda），可能因版本变更或攻略错误；键位可自定义，实现时不应写死。

---

## 9. 服务器 / 房间人数规模与服务器浏览器

### 已确认事实

- 官方服务器规模选项：**32 vs 32（64 人）**、**64 vs 64（128 人）**、**127 vs 127（254 人）**；单服上限 254 人。开发者访谈明确表示不会继续提高上限（网络架构按 254 设计）。
  来源：[官方站](https://joinbattlebit.com/)、[Launch Blog](https://store.steampowered.com/news/posts/?appids=671860&enddate=1686861111&feed=steam_community_announcements)、[MetaForge 开发者访谈](https://metaforge.app/news/8-questions-with-the-developers-behind-battlebit-remastered)（2023-06-20）
- 服务器分为三类（2.1.2 起）：
  1. **Official Servers**：BattleBit 托管，默认规则，官方进度，对局结束投票选图/模式。
  2. **Official Community Servers**：社区托管，官方进度，自定义规则与地图/模式轮换。
  3. **Modded Servers**：社区托管，自定义进度（不计入官方进度），可加载 Mod。
  来源：[Update 2.1.2](https://battlebit.wiki.gg/wiki/Patch_Notes)（2023-09-04）、[Steam 公告](https://store.steampowered.com/news/posts/?appgroupname=BattleBit&appids=671860&enddate=1696207900&feed=steam_community_announcements)
- 服务器浏览器与 Quick Match：
  - Quick Match 可选择只排队某一类服务器；浏览器支持搜索、按服务器类型过滤、区域过滤（2.1.3）、收藏、显示进度标识；过滤器选择会被保存（2.1.4）。
  - 浏览器显示地图、模式、地图尺寸、区域、玩家人数/最大人数、排队人数（QueuePlayers）、昼夜、Ping、是否官方、是否密码、反作弊（EAC）、Tickrate（如 60/120/144 Hz）。
  来源：[Update 2.1.2](https://battlebit.wiki.gg/wiki/Patch_Notes)、[Update 2.1.3](https://battlebit.wiki.gg/wiki/Patch_Notes)、[Update 2.1.4](https://battlebit.wiki.gg/wiki/Patch_Notes/Update_2.1.4)、公开 API 字段实测（2026-12-28）
- 社区服务器可自定义人数与规则（如 64、128、150、198、254 等），可运行旧版地图（Old District / Old Eduardovo / Old Namak / Old OilDunes）、Voxel 模式、全兵种/武器限制等；官方站当前说明社区服需要审批才能上架，**目前不接受新申请**。
  来源：[Update 2.1.1](https://battlebit.wiki.gg/wiki/Patch_Notes)、[官方站 FAQ](https://joinbattlebit.com/)、公开服务器 API（2026-12-28）
- 反作弊：Easy Anti-Cheat（EAC），公开 API 返回 `AntiCheat: "EAC"`。
  来源：[Launch Blog](https://store.steampowered.com/news/posts/?appids=671860&enddate=1686861111&feed=steam_community_announcements)、公开服务器 API

### 推断 / 未知

- **推断**：官方服务器主要运行 254 人 Ultra 规模与 128 人 Big 规模；社区服承担 32v32 以下及非标准模式（Wiki How to play 提到浏览器有 8v8 等非标准房）。
- **未知**：官方服务器具体区域列表/机房数量、匹配队列算法、Tickrate 与人数/模式的强制对应关系（API 中同一模式可见 60/120/144Hz 与自定义 MaxPlayers）。
- **未来变化（未上线）**：3.0 计划官方匹配仅保留 127v127 的 Conquest/Domination，32v32 仅作为社区服选项；Rush、Invasion、Frontline 暂时下架重做。来源：[Dev Blog #4](https://joinbattlebit.com/operation-overhaul-dev-blog-4/)

---

## 10. 证据冲突与关键缺口汇总

| 项 | 情况 | 处理建议 |
| --- | --- | --- |
| 版本号 | Wiki 写 2.2.4，公开服务器 Build 为 `Production 2.2.5 Hotfix` | 以公开 API 实测为准，数值引用 Wiki 时标注可能滞后 |
| 最大人数 | 票面写 128v128；官方最大 127v127 | 以 127v127 = 254 为准 |
| Squad Leader 兵种 | Wiki 顶部仍写 6 兵种，2.1.4 起兵种已禁用 | 视为 5 可选兵种 + 队长身份 |
| Bandage 自疗数值 | 2.0 补丁 +40HP，Bandage 页 40，Gadgets 表 50 | 以官方补丁 40HP 为准，注明 Wiki 冲突 |
| 小队语音键 | Wiki 写 B，部分攻略写 P | 键位可配置，仅作默认值参考 |
| Conquest 票数/时限 | 官方未公布初始票数、bleed 速率、默认时限 | 标注为未知；复刻时作为自定义设计参数 |
| 建筑坍塌阈值 | 官方未公布，社区实测称按墙体/附属部件总血量百分比 | 标注社区推断 |
| 语音距离 | 社区称约 25m，无官方数值 | 标注未知 |
| 3.0 内容 | 所有 3.0 改动均未上线 | 与当前线上基线严格分开，设计时不要混用 |

## 11. 主要来源清单

1. Steam 商店页 — https://store.steampowered.com/app/671860/BattleBit_Remastered/
2. 官方启动博客（2023-06-15）— https://store.steampowered.com/news/posts/?appids=671860&enddate=1686861111&feed=steam_community_announcements
3. 官方站 — https://joinbattlebit.com/
4. Operation Overhaul Dev Blog #2（2026-03-27 前后）— https://joinbattlebit.com/operation-overhaul-dev-blog-2/
5. Operation Overhaul Dev Blog #3（2026-05-27）— https://joinbattlebit.com/operation-overhaul-dev-blog-3/
6. Operation Overhaul Dev Blog #4（2026-07-29）— https://joinbattlebit.com/operation-overhaul-dev-blog-4/
7. 公开服务器 API — https://publicapi.battlebit.cloud/Servers/GetServerList（2026-12-28 实测）
8. 官方 Wiki（wiki.gg）：[Maps](https://battlebit.wiki.gg/wiki/Maps)、[Classes](https://battlebit.wiki.gg/wiki/Classes)、[Weapons](https://battlebit.wiki.gg/wiki/Weapons)、[Vehicles](https://battlebit.wiki.gg/wiki/Vehicles)、[Gadgets](https://battlebit.wiki.gg/wiki/Gadgets)、[Game Modes](https://battlebit.wiki.gg/wiki/Game_Modes)、[Clan](https://battlebit.wiki.gg/wiki/Clan)、[How to play](https://battlebit.wiki.gg/wiki/How_to_play_guide_for_BattleBit_Remastered)、[Patch Notes](https://battlebit.wiki.gg/wiki/Patch_Notes)、[Update 2.1.4](https://battlebit.wiki.gg/wiki/Patch_Notes/Update_2.1.4)、[Update 2.2.4](https://battlebit.wiki.gg/wiki/Patch_Notes/Update_2.2.4)、[Update 3.0](https://battlebit.wiki.gg/wiki/Patch_Notes/Update_3.0_%22Operation_Overhaul%22)
9. Wikipedia — https://en.wikipedia.org/wiki/BattleBit_Remastered
10. 社区/媒体：Steam 讨论（票数机制、语音距离、换座、建造）、Gameranx/GameRant/GGRecon/ItemLevel/TechKuda、Gaming StackExchange（建筑坍塌）、MetaForge 开发者访谈、BattleBit Walrus
