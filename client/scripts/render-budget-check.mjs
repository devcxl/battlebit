#!/usr/bin/env node
// #165 Runtime render budget assertions for 256-entity + destruction/particle benchmarks.
// Usage:
//   node client/scripts/render-budget-check.mjs <render-benchmark.json> [--out result.json] [--json]
// Rules live in render-budget-rules.mjs (thresholds are never relaxed).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RENDER_BUDGET_THRESHOLDS, evaluateRenderBudgetReports } from './render-budget-rules.mjs';

function main() {
  const args = process.argv.slice(2);
  const input = args.find((a) => !a.startsWith('--')) ?? '../docs/dev/runtime-performance/render-benchmark.json';
  const outIdx = args.indexOf('--out');
  const out = outIdx >= 0 ? args[outIdx + 1] : '';
  const jsonOnly = args.includes('--json');
  if (!input) {
    console.error('usage: render-budget-check.mjs <render-benchmark.json> [--out result.json] [--json]');
    process.exit(2);
  }
  const file = path.resolve(input);
  if (!fs.existsSync(file)) {
    console.error(`render-budget-check: input not found: ${file}`);
    process.exit(2);
  }
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const result = {
    generatedAt: new Date().toISOString(),
    source: file,
    thresholds: RENDER_BUDGET_THRESHOLDS,
    ...evaluateRenderBudgetReports(data),
  };
  if (out) {
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(path.resolve(out), `${JSON.stringify(result, null, 2)}\n`);
  }
  if (jsonOnly) {
    console.log(JSON.stringify(result));
  } else {
    console.log(
      `render-budget-check: ok=${result.ok} reports=${result.summary.reports} ` +
        `maxDraw=${result.summary.maxDrawCalls}/<${RENDER_BUDGET_THRESHOLDS.maxDrawCalls} ` +
        `maxTris=${result.summary.maxTriangles}/<${RENDER_BUDGET_THRESHOLDS.maxTriangles} ` +
        `hardwareVerified=${result.summary.hardwareVerified} softwareSkipped=${result.summary.environmentSkipped}`,
    );
    for (const check of result.checks) {
      if (check.status !== 'pass') {
        console.log(`  [${check.status.toUpperCase()}] ${check.label} ${check.name}: actual=${JSON.stringify(check.actual)}${check.note ? ` (${check.note})` : ''}`);
      }
    }
    for (const failure of result.failures) console.log(`  [FAIL] ${failure}`);
  }
  if (!result.ok) process.exit(1);
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
