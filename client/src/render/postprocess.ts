import * as THREE from 'three';

/** 后处理预算：≤2ms（规格 §5.6 / §9.2）。 */
export const POST_PROCESS_BUDGET_MS = 2;

export interface PostProcessBudgetResult {
  ms: number;
  budgetMs: number;
  withinBudget: boolean;
}

export interface PostProcessMeasurement extends PostProcessBudgetResult {
  measuredFrames: number;
  p50Ms: number;
  p95Ms: number;
  fallback: boolean;
}

export function evaluatePostProcessBudget(ms: number): PostProcessBudgetResult {
  const safe = Number.isFinite(ms) && ms >= 0 ? ms : 0;
  return {
    ms: safe,
    budgetMs: POST_PROCESS_BUDGET_MS,
    withinBudget: safe <= POST_PROCESS_BUDGET_MS,
  };
}

/** 可注入时钟的测量包装，便于 vitest 精确断言预算判断。 */
export function measurePostProcess(
  pass: () => void,
  now: () => number = () => performance.now(),
): number {
  const start = now();
  pass();
  return Math.max(0, now() - start);
}

export interface PostProcessPassOptions {
  width: number;
  height: number;
  pixelRatio: number;
  bloom?: boolean;
}

/**
 * 轻量后处理链：场景渲染到离屏 RenderTarget，再用单全屏 quad 做输出
 * （色彩/可选轻量 Bloom 混合）。失败时回退前向渲染（fallback=true）。
 */
export class PostProcessPass {
  readonly target: THREE.WebGLRenderTarget;
  readonly postScene = new THREE.Scene();
  readonly postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  readonly material: THREE.ShaderMaterial;
  readonly quad: THREE.Mesh;
  bloom: boolean;
  fallback = false;
  lastMs = 0;
  private readonly samples: number[] = [];
  private readonly maxSamples = 300;

  constructor(options: PostProcessPassOptions) {
    const w = Math.max(1, Math.round(options.width * options.pixelRatio));
    const h = Math.max(1, Math.round(options.height * options.pixelRatio));
    this.target = new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
    });
    this.bloom = options.bloom ?? false;
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: this.target.texture },
        uBloom: { value: this.bloom ? 1 : 0 },
        uTexel: { value: new THREE.Vector2(1 / w, 1 / h) },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform sampler2D tDiffuse;
        uniform float uBloom;
        uniform vec2 uTexel;
        varying vec2 vUv;
        vec3 rgbSample(vec2 uv) {
          vec4 c = texture2D(tDiffuse, uv);
          return c.rgb / max(c.a, 0.0001);
        }
        void main() {
          vec4 base = texture2D(tDiffuse, vUv);
          vec3 color = base.rgb;
          if (base.a > 0.0001) color /= base.a;
          if (uBloom > 0.5) {
            // 轻量 4 邻域亮度混合，替代多 pass 重 Bloom。
            vec3 sum = vec3(0.0);
            sum += rgbSample(vUv + vec2(uTexel.x * 2.0, 0.0));
            sum += rgbSample(vUv - vec2(uTexel.x * 2.0, 0.0));
            sum += rgbSample(vUv + vec2(0.0, uTexel.y * 2.0));
            sum += rgbSample(vUv - vec2(0.0, uTexel.y * 2.0));
            sum *= 0.25;
            float luma = dot(sum, vec3(0.2126, 0.7152, 0.0722));
            float highlight = smoothstep(0.65, 1.0, luma);
            color += sum * highlight * 0.25;
          }
          gl_FragColor = vec4(color, 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    this.quad.frustumCulled = false;
    this.postScene.add(this.quad);
  }

  setSize(width: number, height: number, pixelRatio: number): void {
    const w = Math.max(1, Math.round(width * pixelRatio));
    const h = Math.max(1, Math.round(height * pixelRatio));
    this.target.setSize(w, h);
    const texel = this.material.uniforms.uTexel.value as THREE.Vector2;
    texel.set(1 / w, 1 / h);
  }

  setBloom(enabled: boolean): void {
    this.bloom = enabled;
    this.material.uniforms.uBloom.value = enabled ? 1 : 0;
  }

  /** 执行后处理并返回本次耗时（毫秒）。失败时回退并标记 fallback。 */
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): number {
    const start = performance.now();
    try {
      const prevTarget = renderer.getRenderTarget();
      renderer.setRenderTarget(this.target);
      renderer.clear();
      renderer.render(scene, camera);
      renderer.setRenderTarget(prevTarget);
      const prevAutoClear = renderer.autoClear;
      renderer.autoClear = false;
      renderer.render(this.postScene, this.postCamera);
      renderer.autoClear = prevAutoClear;
      renderer.setRenderTarget(null);
    } catch {
      this.fallback = true;
      try {
        renderer.setRenderTarget(null);
      } catch {
        // Ignore cleanup errors after a failed pass.
      }
      renderer.render(scene, camera);
    }
    const elapsed = Math.max(0, performance.now() - start);
    this.lastMs = elapsed;
    this.samples.push(elapsed);
    if (this.samples.length > this.maxSamples) this.samples.shift();
    return elapsed;
  }

  getMeasurement(): PostProcessMeasurement {
    const sorted = [...this.samples].sort((a, b) => a - b);
    const percentile = (p: number): number => {
      if (sorted.length === 0) return this.lastMs;
      const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
      return sorted[idx];
    };
    const budget = evaluatePostProcessBudget(this.lastMs);
    return {
      ...budget,
      measuredFrames: sorted.length,
      p50Ms: percentile(50),
      p95Ms: percentile(95),
      fallback: this.fallback,
    };
  }

  resetSamples(): void {
    this.samples.length = 0;
  }

  dispose(): void {
    this.target.dispose();
    this.quad.geometry.dispose();
    this.material.dispose();
  }
}
