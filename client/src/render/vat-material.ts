import * as THREE from 'three';
import type { BakedModel } from '../models/types';
import { MAX_VAT_ANIMATIONS, VAT_FPS } from '../models/vat-baker';

export const VAT_FRAGMENT_SHADER = `
uniform vec3 uBaseColor;
uniform vec3 uLightDir;
uniform vec3 uLightColor;
uniform vec3 uAmbientColor;
uniform float uDetailStrength;
varying vec3 vNormal;
varying vec3 vColor;
varying vec3 vRestPos;
varying vec3 vWorldPos;
#ifdef USE_PART_COLOR
varying vec4 vPartColor;
#endif

vec3 srgbToLinear(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(2.2));
}

float hash31(vec3 p) {
  return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453123);
}

float valueNoise(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash31(i);
  float n100 = hash31(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash31(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash31(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash31(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash31(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash31(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash31(i + vec3(1.0, 1.0, 1.0));
  float nx00 = mix(n000, n100, f.x);
  float nx10 = mix(n010, n110, f.x);
  float nx01 = mix(n001, n101, f.x);
  float nx11 = mix(n011, n111, f.x);
  return mix(mix(nx00, nx10, f.y), mix(nx01, nx11, f.y), f.z);
}

// Subtle camouflage blotches + fabric grain driven by rest-space position so
// patterns stay fixed to the body while limbs animate.
vec3 applyCamo(vec3 base, float mask) {
  float cloth = smoothstep(0.01, 0.08, base.g) * (1.0 - mask) * uDetailStrength;
  if (cloth <= 0.001) return base;
  float n = valueNoise(vRestPos * vec3(8.0, 8.0, 8.0)) * 0.65
    + valueNoise(vRestPos * vec3(18.0, 18.0, 18.0)) * 0.35;
  vec3 darkCamo = vec3(0.045, 0.038, 0.022);
  vec3 lightCamo = vec3(0.20, 0.19, 0.115);
  base = mix(base, darkCamo, smoothstep(0.56, 0.68, n) * 0.72 * cloth);
  base = mix(base, lightCamo, smoothstep(0.42, 0.31, n) * 0.34 * cloth);
  float grain = valueNoise(vRestPos * 42.0);
  base *= mix(0.88, 1.08, grain * cloth + (1.0 - cloth));
  return base;
}

void main() {
  vec3 n = normalize(vNormal);
  vec3 L = normalize(uLightDir);
  float ndl = max(dot(n, L), 0.0);
  // Soft wrap lighting keeps dark olive/charcoal readable in shade.
  float wrap = max((dot(n, L) + 0.28) / 1.28, 0.0);
  float sky = 0.5 + 0.5 * n.y;
  float ao = mix(0.58, 1.0, clamp(n.y * 0.5 + 0.5, 0.0, 1.0));
  vec3 viewDir = normalize(cameraPosition - vWorldPos);
  float rim = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);
  vec3 color;
#ifdef USE_PART_COLOR
  float teamMask = clamp(vPartColor.a, 0.0, 1.0);
  vec3 baseLinear = srgbToLinear(vPartColor.rgb);
  baseLinear = applyCamo(baseLinear, teamMask);
  vec3 teamTint = mix(vec3(1.0), vColor, teamMask);
  color = baseLinear * teamTint;
  vec3 ambient = uAmbientColor * mix(0.80, 1.15, sky) * ao;
  color *= ambient + uLightColor * mix(wrap, ndl, 0.65) * 0.86;
  color += rim * mix(vec3(0.05, 0.06, 0.07), vec3(0.03, 0.04, 0.05), teamMask);
#else
  vec3 baseLinear = srgbToLinear(uBaseColor);
  color = baseLinear * vColor;
  vec3 ambient = uAmbientColor * mix(0.80, 1.15, sky) * ao;
  color *= ambient + uLightColor * mix(wrap, ndl, 0.65) * 0.86;
  color += rim * vec3(0.05, 0.06, 0.07);
#endif
  gl_FragColor = vec4(color, 1.0);
}
`;

export const VAT_VERTEX_SHADER = `
uniform sampler2D uVatTexture;
uniform vec2 uVatSize;
uniform vec4 uAnimInfo[${MAX_VAT_ANIMATIONS}];
uniform float uTime;

attribute vec4 aSkinIndex;
attribute vec4 aSkinWeight;
attribute float aAnimState;
attribute float aTimeOffset;

varying vec3 vNormal;
varying vec3 vColor;
varying vec3 vRestPos;
varying vec3 vWorldPos;
#ifdef USE_PART_COLOR
attribute vec4 aPartColor;
varying vec4 vPartColor;
#endif

mat4 makeJointMatrix(vec4 q, vec4 t) {
  float len = length(q);
  vec4 n = len > 0.00001 ? q / len : vec4(0.0, 0.0, 0.0, 1.0);
  float x = n.x, y = n.y, z = n.z, w = n.w;
  vec3 col0 = vec3(1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y + z * w), 2.0 * (x * z - y * w));
  vec3 col1 = vec3(2.0 * (x * y - z * w), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z + x * w));
  vec3 col2 = vec3(2.0 * (x * z + y * w), 2.0 * (y * z - x * w), 1.0 - 2.0 * (x * x + y * y));
  return mat4(vec4(col0, 0.0), vec4(col1, 0.0), vec4(col2, 0.0), vec4(t.xyz, 1.0));
}

mat4 sampleJoint(float joint, float row0, float row1, float t) {
  float base = joint * 2.0;
  float y0 = (row0 + 0.5) / uVatSize.y;
  float y1 = (row1 + 0.5) / uVatSize.y;
  vec4 q0 = texture2D(uVatTexture, vec2((base + 0.5) / uVatSize.x, y0));
  vec4 q1 = texture2D(uVatTexture, vec2((base + 0.5) / uVatSize.x, y1));
  vec4 t0 = texture2D(uVatTexture, vec2((base + 1.5) / uVatSize.x, y0));
  vec4 t1 = texture2D(uVatTexture, vec2((base + 1.5) / uVatSize.x, y1));
  return makeJointMatrix(mix(q0, q1, t), mix(t0, t1, t));
}

void main() {
  int ai = clamp(int(floor(aAnimState + 0.5)), 0, ${MAX_VAT_ANIMATIONS - 1});
  vec4 info = uAnimInfo[ai];
  float frames = max(info.y, 1.0);
  float duration = max(info.z, 0.001);
  float localTime = mod(uTime + aTimeOffset, duration);
  float f = frames > 1.0 ? (localTime / duration) * (frames - 1.0) : 0.0;
  float f0 = floor(f);
  float f1 = min(f0 + 1.0, frames - 1.0);
  float alpha = f - f0;
  float row0 = info.x + f0;
  float row1 = info.x + f1;

  vec3 skinnedPos = vec3(0.0);
  vec3 skinnedNormal = vec3(0.0);
  float totalWeight = 0.0;
  for (int i = 0; i < 4; i++) {
    float w = aSkinWeight[i];
    if (w > 0.0001) {
      float joint = aSkinIndex[i];
      mat4 m = sampleJoint(joint, row0, row1, alpha);
      skinnedPos += w * (m * vec4(position, 1.0)).xyz;
      skinnedNormal += w * (mat3(m) * normal);
      totalWeight += w;
    }
  }
  if (totalWeight <= 0.0001) {
    skinnedPos = position;
    skinnedNormal = normal;
  }
  vec4 localPos = vec4(skinnedPos, 1.0);
  vec3 localNormal = normalize(skinnedNormal);

  #ifdef USE_INSTANCING
    vec4 worldPos = modelMatrix * instanceMatrix * localPos;
    mat3 normalMatrixWorld = mat3(modelMatrix * instanceMatrix);
  #else
    vec4 worldPos = modelMatrix * localPos;
    mat3 normalMatrixWorld = mat3(modelMatrix);
  #endif

  vNormal = normalize(normalMatrixWorld * localNormal);
  vRestPos = position;
  vWorldPos = worldPos.xyz;
  #ifdef USE_INSTANCING_COLOR
    vColor = instanceColor;
  #else
    vColor = vec3(1.0);
  #endif
  #ifdef USE_PART_COLOR
    vPartColor = aPartColor;
  #endif
  gl_Position = projectionMatrix * viewMatrix * worldPos;
}
`;

export function createVatTexture(baked: BakedModel): THREE.DataTexture {
  const texture = new THREE.DataTexture(
    new Float32Array(baked.vat.data),
    baked.vat.width,
    baked.vat.height,
    THREE.RGBAFormat,
    THREE.FloatType,
  );
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.generateMipmaps = false;
  texture.flipY = false;
  texture.needsUpdate = true;
  return texture;
}

function detailStrengthFor(baked: BakedModel): number {
  if (baked.type === 'character') return 1;
  if (baked.type === 'vehicle') return 0.16;
  return 0.18;
}

export function createVatMaterial(baked: BakedModel): THREE.ShaderMaterial {
  const animInfo: THREE.Vector4[] = [];
  for (let i = 0; i < MAX_VAT_ANIMATIONS; i += 1) {
    const anim = baked.animations[i];
    animInfo.push(
      anim
        ? new THREE.Vector4(
            anim.startRow,
            anim.frameCount,
            anim.duration,
            baked.vat.fps || VAT_FPS,
          )
        : new THREE.Vector4(0, 1, 1, VAT_FPS),
    );
  }
  const material = new THREE.ShaderMaterial({
    name: `${baked.name}:vat`,
    vertexShader: VAT_VERTEX_SHADER,
    fragmentShader: VAT_FRAGMENT_SHADER,
    defines: baked.colors ? { USE_PART_COLOR: '' } : {},
    uniforms: {
      uVatTexture: { value: createVatTexture(baked) },
      uVatSize: { value: new THREE.Vector2(baked.vat.width, baked.vat.height) },
      uAnimInfo: { value: animInfo },
      uTime: { value: 0 },
      uBaseColor: {
        value: new THREE.Vector3(
          baked.material.baseColorFactor[0],
          baked.material.baseColorFactor[1],
          baked.material.baseColorFactor[2],
        ),
      },
      uLightDir: { value: new THREE.Vector3(0.4, 0.9, 0.35).normalize() },
      uLightColor: { value: new THREE.Vector3(1.0, 0.95, 0.86) },
      uAmbientColor: { value: new THREE.Vector3(0.50, 0.54, 0.60) },
      uDetailStrength: { value: detailStrengthFor(baked) },
    },
  });
  material.userData = {
    kind: 'vat',
    modelName: baked.name,
    modelMaterial: baked.material,
    partitioned: Boolean(baked.colors),
  };
  return material;
}

export function setVatMaterialTime(material: THREE.Material, seconds: number): void {
  if (material instanceof THREE.ShaderMaterial) {
    const uniform = material.uniforms.uTime;
    if (uniform) uniform.value = seconds;
  }
}
