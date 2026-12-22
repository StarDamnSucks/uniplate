export interface WebVitalsSample {
  lcpMs: number;
  inpMs: number;
  cls: number;
}

export interface WebVitalsBudget extends WebVitalsSample {}

export interface WebVitalsBudgetFile {
  sampleCount: number;
  pages: Record<string, WebVitalsBudget>;
}

export interface WebVitalsCheck {
  metric: "lcpMs" | "inpMs" | "cls";
  actual: number;
  limit: number;
  ok: boolean;
}

export function median(values: number[]): number;
export function summarizeSamples(samples: WebVitalsSample[]): WebVitalsSample;
export function evaluateWebVitals(
  metrics: WebVitalsSample,
  budget: WebVitalsBudget,
): WebVitalsCheck[];
export function formatWebVitalsChecks(
  page: string,
  checks: WebVitalsCheck[],
): string;
