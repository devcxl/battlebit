#!/usr/bin/env node
// Generates the TTK table (body shots, HP 100, no armor) using the same
// piecewise-linear falloff + rounding rules as server/internal/combat.
// Usage: node client/scripts/ttk-report.mjs [distance...]
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const data = JSON.parse(
  readFileSync(resolve(here, '../../shared/data/weapons.json'), 'utf8'),
);
const distances = process.argv.slice(2).map(Number).filter((n) => Number.isFinite(n));
const bands = distances.length > 0 ? distances : [0, 20, 50, 100, 150, 300];
const targetHp = 100;

function falloffMultiplier(w, distance) {
  const pts = w.falloff;
  if (!pts || pts.length === 0) return 1;
  if (distance <= pts[0].distance) return pts[0].multiplier;
  for (let i = 1; i < pts.length; i += 1) {
    const a = pts[i - 1];
    const b = pts[i];
    if (distance <= b.distance) {
      const span = b.distance - a.distance;
      if (span <= 0) return b.multiplier;
      const t = (distance - a.distance) / span;
      return a.multiplier + (b.multiplier - a.multiplier) * t;
    }
  }
  return pts[pts.length - 1].multiplier;
}

function ttk(w, distance) {
  const dmg = Math.max(0, Math.round(w.damage * falloffMultiplier(w, distance)));
  const shots = dmg > 0 ? Math.ceil(targetHp / dmg) : Infinity;
  return { dmg, shots, seconds: (shots - 1) / w.fireRate };
}

const weapons = data.weapons.filter((w) => w.numericId >= 100);
const header = [
  '武器',
  '类别',
  '伤害',
  '射速',
  ...bands.map((d) => `${d}m 伤害/弹数/TTK`),
];
const lines = [];
lines.push(`| ${header.join(' | ')} |`);
lines.push(`| ${header.map(() => '---').join(' | ')} |`);
for (const w of weapons) {
  const cells = bands.map((d) => {
    const row = ttk(w, d);
    return `${row.dmg}/${row.shots}/${row.seconds.toFixed(3)}s`;
  });
  lines.push(`| ${w.id} | ${w.category} | ${w.damage} | ${w.fireRate.toFixed(2)} | ${cells.join(' | ')} |`);
}
process.stdout.write(lines.join('\n') + '\n');
