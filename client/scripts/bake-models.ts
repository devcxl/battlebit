import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  validateModelDocument,
  validateModelManifest,
  validateModelRegistry,
} from '../src/models/validate.ts';
import { bakeModel } from '../src/models/vat-baker.ts';
import type { BakedBundle, BakedModel } from '../src/models/types.ts';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(scriptDir, '..');
const sharedModelsDir = path.resolve(clientDir, '../shared/models');
const registryPath = path.join(sharedModelsDir, 'registry.json');
const outputPath = path.join(sharedModelsDir, 'baked/models.baked.json');

function relPosix(from: string, to: string): string {
  return path.relative(from, to).split(path.sep).join('/');
}

function sha256(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function bakeAll(): string {
  const registry = validateModelRegistry(JSON.parse(fs.readFileSync(registryPath, 'utf8')));
  const models: Record<string, BakedModel> = {};

  for (const [key, entry] of Object.entries(registry.models)) {
    const manifestPath = path.resolve(sharedModelsDir, entry.manifest);
    if (!manifestPath.startsWith(sharedModelsDir + path.sep)) {
      throw new Error(`registry model ${key}: manifest escapes shared/models`);
    }
    const manifest = validateModelManifest(JSON.parse(fs.readFileSync(manifestPath, 'utf8')));
    const modelPath = path.resolve(path.dirname(manifestPath), manifest.model.file);
    if (!modelPath.startsWith(path.dirname(manifestPath) + path.sep)) {
      throw new Error(`model ${key}: manifest model.file escapes manifest directory`);
    }
    const modelBytes = fs.readFileSync(modelPath);
    const actualSha = sha256(modelBytes);
    if (actualSha !== manifest.model.sha256) {
      throw new Error(
        `model ${key}: sha256 ${actualSha} does not match manifest ${manifest.model.sha256}`,
      );
    }
    const model = validateModelDocument(JSON.parse(modelBytes.toString('utf8')));
    if (model.name !== manifest.model.name || model.type !== manifest.model.type) {
      throw new Error(
        `model ${key}: identity ${model.name}/${model.type} does not match manifest ${manifest.model.name}/${manifest.model.type}`,
      );
    }
    if (model.schemaVersion !== manifest.model.schemaVersion) {
      throw new Error(`model ${key}: schemaVersion does not match manifest`);
    }
    const baked = bakeModel(model, {
      source: {
        registryKey: key,
        manifest: relPosix(sharedModelsDir, manifestPath),
        model: relPosix(sharedModelsDir, modelPath),
        modelSha256: actualSha,
      },
    });
    models[key] = baked;
  }

  const bundle: BakedBundle = {
    schemaVersion: 'battlebit.model-baked-bundle/v1',
    generator: 'client/scripts/bake-models.ts',
    models,
  };
  return `${serializeValue(bundle, '')}\n`;
}

function serializeValue(value: unknown, indent: string): string {
  if (Array.isArray(value)) {
    if (value.every((item) => typeof item === 'number')) {
      return `[${value.join(',')}]`;
    }
    if (value.length === 0) return '[]';
    const next = indent + '  ';
    const items = value.map((item) => `${next}${serializeValue(item, next)}`);
    return `[\n${items.join(',\n')}\n${indent}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(
      ([, item]) => item !== undefined,
    );
    if (entries.length === 0) return '{}';
    const next = indent + '  ';
    const lines = entries.map(
      ([key, item]) => `${next}${JSON.stringify(key)}: ${serializeValue(item, next)}`,
    );
    return `{\n${lines.join(',\n')}\n${indent}}`;
  }
  return JSON.stringify(value);
}

const checkMode = process.argv.includes('--check');
const json = bakeAll();
if (checkMode) {
  if (!fs.existsSync(outputPath)) {
    console.error(`baked models missing: ${outputPath}`);
    process.exit(1);
  }
  const existing = fs.readFileSync(outputPath, 'utf8');
  if (existing !== json) {
    console.error('baked models are stale; run npm run bake:models');
    process.exit(1);
  }
  console.log(`ok: ${relPosix(clientDir, outputPath)} is up to date`);
} else {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, json);
  const keys = Object.keys((JSON.parse(json) as BakedBundle).models);
  const size = Buffer.byteLength(json);
  console.log(`baked ${keys.length} model(s) -> ${relPosix(clientDir, outputPath)} (${size} bytes)`);
}
