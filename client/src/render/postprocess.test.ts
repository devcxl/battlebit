import * as THREE from 'three';
import {
  POST_PROCESS_BUDGET_MS,
  PostProcessPass,
  evaluatePostProcessBudget,
  measurePostProcess,
} from './postprocess';

describe('post-process measurement and budget', () => {
  it('evaluates the <=2ms post-process budget at boundaries', () => {
    expect(POST_PROCESS_BUDGET_MS).toBe(2);
    expect(evaluatePostProcessBudget(0).withinBudget).toBe(true);
    expect(evaluatePostProcessBudget(1.99).withinBudget).toBe(true);
    expect(evaluatePostProcessBudget(2).withinBudget).toBe(true);
    expect(evaluatePostProcessBudget(2.01).withinBudget).toBe(false);
    expect(evaluatePostProcessBudget(Number.NaN).withinBudget).toBe(true);
    expect(evaluatePostProcessBudget(-5).ms).toBe(0);
  });

  it('measures a pass with an injectable clock', () => {
    let t = 100;
    const elapsed = measurePostProcess(() => {
      t += 1.5;
    }, () => t);
    expect(elapsed).toBeCloseTo(1.5, 5);
  });

  it('applies tone mapping/color space in the output pass and toggles FXAA', () => {
    const pass = new PostProcessPass({ width: 320, height: 180, pixelRatio: 1, bloom: false });
    try {
      // 场景渲染到离屏目标是线性未色调映射的，输出 pass 统一做 tonemapping + sRGB 编码，避免重复/缺失色调映射
      expect(pass.material.fragmentShader).toContain('#include <tonemapping_fragment>');
      expect(pass.material.fragmentShader).toContain('#include <colorspace_fragment>');
      expect(pass.material.toneMapped).toBe(true);
      expect(pass.fxaa).toBe(true);
      expect(pass.material.uniforms.uFxaa.value).toBe(1);
      pass.setFxaa(false);
      expect(pass.fxaa).toBe(false);
      expect(pass.material.uniforms.uFxaa.value).toBe(0);
      const noFxaa = new PostProcessPass({ width: 320, height: 180, pixelRatio: 1, fxaa: false });
      expect(noFxaa.material.uniforms.uFxaa.value).toBe(0);
      noFxaa.dispose();
    } finally {
      pass.dispose();
    }
  });

  it('builds p50/p95 measurements and falls back to forward render on failure', () => {
    const pass = new PostProcessPass({ width: 320, height: 180, pixelRatio: 1, bloom: true });
    try {
      pass.setSize(640, 360, 2);
      pass.setBloom(false);
      expect(pass.material.uniforms.uBloom.value).toBe(0);
      pass.setBloom(true);
      expect(pass.material.uniforms.uBloom.value).toBe(1);

      let throwOnTarget = false;
      let forwardRenders = 0;
      const fakeRenderer = {
        autoClear: true,
        getRenderTarget: () => null,
        setRenderTarget: () => {
          if (throwOnTarget) throw new Error('render target unsupported');
        },
        clear: () => {},
        render: () => {
          if (!throwOnTarget) return;
          forwardRenders += 1;
        },
      };
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera();
      const ms = pass.render(
        fakeRenderer as unknown as THREE.WebGLRenderer,
        scene,
        camera,
      );
      expect(ms).toBeGreaterThanOrEqual(0);
      expect(pass.fallback).toBe(false);

      throwOnTarget = true;
      pass.render(fakeRenderer as unknown as THREE.WebGLRenderer, scene, camera);
      expect(pass.fallback).toBe(true);
      expect(forwardRenders).toBe(1);
      const measurement = pass.getMeasurement();
      expect(measurement.measuredFrames).toBe(2);
      expect(measurement.fallback).toBe(true);
      expect(measurement.budgetMs).toBe(2);
      expect(measurement.p50Ms).toBeLessThanOrEqual(measurement.p95Ms);
    } finally {
      pass.dispose();
    }
  });
});
