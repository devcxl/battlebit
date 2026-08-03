# CC0 美术资源接入规范

## 目标

为 BattleBit 单人复刻引入可随构建产物发布的免费美术资源，同时保留程序化低模作为加载失败和资源缺失时的兜底。

## 规则

1. 仅接入 `CC0-1.0` 或等效公共领域资源；不接受“免费使用但禁止商用/禁止修改”的资源。
2. 资源必须下载到仓库本地，禁止运行时从 CDN、素材站或作者主页加载。
3. 每个资源均须在 `src/assets/licenses/ASSET_MANIFEST.json` 记录来源、作者、授权、下载日期、SHA-256 和本地改动。
4. 模型放入 `src/assets/models/`，环境贴图放入 `src/assets/textures/`，授权原文放入 `src/assets/licenses/`。
5. GLB 加载失败时保留程序化模型；资源加载不能阻塞进入 Match。
6. 环境贴图最大边长为 `1024px`，优先使用 WebP/KTX2 的离线产物。

## 预选来源

| 用途 | 来源 | 授权 |
| --- | --- | --- |
| 敌方/友方角色 | Quaternius Ultimate Modular Men Pack | CC0-1.0 |
| 低模枪械 | Quaternius Ultimate Guns Pack | CC0-1.0 |
| 备选手枪与环境资源 | Poly Haven | CC0-1.0 |
| HUD 图标 | Kenney | CC0-1.0 |

已集成资源与 SHA-256 位于 `src/assets/licenses/ASSET_MANIFEST.json`。其余预选来源在实际下载前必须重新核对授权并写入清单。
