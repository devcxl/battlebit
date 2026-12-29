export const RENDER_BUDGET_THRESHOLDS: {
  maxDrawCalls: number;
  maxTriangles: number;
  postProcessP95Ms: number;
  minEntities: number;
  minFrames: number;
};
export function isSoftwareRenderer(text: unknown): boolean;
export function evaluateRenderBudgetReports(
  data: unknown,
  thresholds?: typeof RENDER_BUDGET_THRESHOLDS,
): {
  ok: boolean;
  thresholds: typeof RENDER_BUDGET_THRESHOLDS;
  summary: {
    reports: number;
    maps: string[];
    qualities: unknown[];
    hardwareVerified: number;
    environmentSkipped: number;
    countsWithinBudget: number;
    hardwareFrameRateVerified: number;
    hardwarePostProcessVerified: number;
    softwarePostProcessSkipped: number;
    softwareFrameRateSkipped: number;
    maxDrawCalls: number;
    maxTriangles: number;
  };
  checks: Array<{ label: string; name: string; status: string; actual: unknown; budget: unknown; note: string }>;
  failures: string[];
};
