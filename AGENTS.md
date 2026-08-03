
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
