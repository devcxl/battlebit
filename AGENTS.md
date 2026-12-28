
## 前端调试

使用这个 chromium --remote-debugging-port 9222
加上 这个 playwright-cli 一起进行调试


## Project Profile

- test command: `npm test -- run`
- test file patterns: `src/**/*.test.ts`
- implementation file patterns: `src/**/*.ts`
- tdd default mode: `strict`
- version bump rule: `breaking→major, feature→minor, fix→patch`
- version file: `package.json`
- tag format: `v{version}`
- release workflow: `.github/workflows/release.yml`

## Gamedev Skills（项目级）
项目内 gamedev skills 位于 `.opencode/skills/gamedev/`（来源 commit 与许可见该目录 `PROVENANCE.md`、`LICENSE`、`NOTICE`）。仅安装以下技能 + `router`，上游其余技能未安装，不要假设存在：
- 画面/渲染：`threejs-scene-setup`、`threejs-materials-lighting`、`game-visuals`、`shader-programming`
- 射击/手感/相机/输入：`fps-shooter`、`game-feel`、`camera-systems`、`input-systems`
- HUD/引导/关卡：`game-ui-ux`、`level-design`
- 音频：`audio-design`
- 性能：`performance-optimization`
- 浏览器试玩验收：`web-game-playtest`
- 不确定选哪个时先加载 `router`

使用规则：
- 只在任务命中对应领域时加载当前 1–2 个 skill；先用现有工作流（grilling/domain-modeling/to-tickets/implement/tdd/code-review/research）推进，gamedev skill 只提供领域技法与检查清单。
- 浏览器试玩/验收以 `web-game-playtest` 的 before→input→after + 截图/状态/错误证据为准，工具仍用项目 Chromium 9222 + `playwright-cli` 与 `client/e2e`；不要引入生产依赖。
- 上游 three.js 示例以 r188 为基准，本项目 `three@^0.185.1`：先读已装版本，只采用不要求升级的写法；不切换到 WebGPURenderer。
- skill 中的 Godot/Unity 代码与检查脚本只作技法参考；本项目用 TS/React/Three.js/Go 对应实现。
- 资产/音频变更仍遵守 ADR-8/9、`docs/dev/guides/cc0-asset-policy.md`、`docs/dev/audio-pipeline.md` 与 `audio-import verify`。
