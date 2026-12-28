import * as THREE from 'three';
import type { BakedModel } from '../models/types';
import { MAX_VAT_ANIMATIONS, VAT_FPS } from '../models/vat-baker';

export const VAT_FRAGMENT_SHADER = `
uniform vec3 uBaseColor;
uniform vec3 uLightDir;
uniform vec3 uLightColor;
uniform vec3 uAmbientColor;
varying vec3 vNormal;
varying vec3 vColor;
#ifdef USE_PART_COLOR
varying vec4 vPartColor;
#endif

void main() {
  vec3 n = normalize(vNormal);
  float ndl = max(dot(n, normalize(uLightDir)), 0.0);
#ifdef USE_PART_COLOR
  vec3 base = vPartColor.rgb;
  vec3 teamTint = mix(vec3(1.0), vColor, clamp(vPartColor.a, 0.0, 1.0));
  vec3 color = base * teamTint * (uAmbientColor + uLightColor * ndl);
#else
  vec3 color = uBaseColor * vColor * (uAmbientColor + uLightColor * ndl);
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
#ifdef USE_PART_COLOR
attribute vec4 aPartColor;
varying vec4 vPartColor;
#endif

mat4 sampleJoint(float joint, float row) {
  float base = joint * 4.0;
  float y = (row + 0.5) / uVatSize.y;
  vec4 c0 = texture2D(uVatTexture, vec2((base + 0.5) / uVatSize.x, y));
  vec4 c1 = texture2D(uVatTexture, vec2((base + 1.5) / uVatSize.x, y));
  vec4 c2 = texture2D(uVatTexture, vec2((base + 2.5) / uVatSize.x, y));
  vec4 c3 = texture2D(uVatTexture, vec2((base + 3.5) / uVatSize.x, y));
  return mat4(c0, c1, c2, c3);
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
      mat4 m0 = sampleJoint(joint, row0);
      mat4 m1 = sampleJoint(joint, row1);
      mat4 m = mat4(
        mix(m0[0], m1[0], alpha),
        mix(m0[1], m1[1], alpha),
        mix(m0[2], m1[2], alpha),
        mix(m0[3], m1[3], alpha)
      );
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
      uLightColor: { value: new THREE.Vector3(1.05, 1.0, 0.92) },
      uAmbientColor: { value: new THREE.Vector3(0.5, 0.54, 0.6) },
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
