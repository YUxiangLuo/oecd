/**
 * Post-run inline tariff rate (τ) slider inside Steps 11–14 RegressionResultCard.
 * Uses only the already-estimated linear model (no extra API calls, no session PUTs) to show
 * linear model-implied Year 2+ ΔY and 95% interval as τ varies over 0%–60%.
 */
import { useId, useState } from "react";
import { stripNegativeZero } from "../format";
import {
  chartDisplayScale,
  depvarKind,
  estimateDigits,
  globalInferenceIsSuppressed,
  headlineCoefficient,
  signed,
  standardizedDigits,
  standardizedEffect,
  withCountUnit,
} from "../regression-verdict";
import { perPointReading } from "../regression-workbench-table";
import type { CoefStat, RegressionOutcome, RegressionResponse } from "../types";
import type { RegressionExample } from "./result-text";
import "./tariff-delta-slider.css";

const MIN_TAU_PERCENT = 0;
const MAX_TAU_PERCENT = 60;
const DEFAULT_TAU_PERCENT = 25;
const PRESET_TAU_PERCENTS = [10, 25, 40, 60] as const;

export interface TariffDeltaSliderProps {
  outcome: RegressionOutcome;
  response: RegressionResponse;
  examples: RegressionExample[];
  metricLabel?: string;
}

export interface TariffDeltaComputation {
  tauPercent: number;
  wPercentText: string;
  xPoints: number;
  xText: string;
  perPointText: string;
  delta: number;
  deltaText: string;
  ciLow: number | null;
  ciHigh: number | null;
  ciText: string | null;
  sdDelta: number | null;
  sdText: string | null;
  suppressed: boolean;
}

function formatPercent(share: number): string {
  if (!Number.isFinite(share) || share === 0) return "0";
  const points = share * 100;
  const digits = points > 0 && points < 0.005 ? Math.min(6, Math.ceil(-Math.log10(points)) + 1) : 2;
  return stripNegativeZero(points.toFixed(digits));
}

/** Pick the first example eligible for τ → X → ΔY exploration (non-imposer, goods industry, positive w). */
export function selectDeltaSliderExample(examples: readonly RegressionExample[]): (RegressionExample & { w: number }) | null {
  const candidates = examples
    .filter((item): item is RegressionExample & { w: number } =>
      !item.imposer && !item.service && typeof item.w === "number" && Number.isFinite(item.w) && item.w > 0,
    );
  return candidates.find((item) => item.x > 0 || (item.tau ?? 0) > 0) ?? candidates[0] ?? null;
}

/** Compute linear model-implied ΔY and 95% interval for a given τ% and first-year US export share w. */
export function computeTariffDelta({
  outcome,
  response,
  coefficient,
  w,
  tauPercent,
}: {
  outcome: RegressionOutcome;
  response: Pick<RegressionResponse, "design" | "result">;
  coefficient: CoefStat;
  w: number;
  tauPercent: number;
}): TariffDeltaComputation {
  const clampedTau = Math.max(MIN_TAU_PERCENT, Math.min(MAX_TAU_PERCENT, Math.round(tauPercent)));
  const safeW = Number.isFinite(w) && w > 0 ? w : 0;
  const x = safeW * (clampedTau / 100);
  const xPoints = x * 100;
  const kind = depvarKind(outcome, response.design);
  const { scale } = chartDisplayScale(outcome, response.design);
  const suppressed = globalInferenceIsSuppressed(response.result.status, response.result.support);

  const hasCi = !suppressed
    && coefficient.ci_low != null
    && coefficient.ci_high != null
    && Number.isFinite(coefficient.ci_low)
    && Number.isFinite(coefficient.ci_high)
    && coefficient.ci_low <= coefficient.coef
    && coefficient.coef <= coefficient.ci_high;

  const delta = coefficient.coef * scale * xPoints;
  const ciLow = hasCi ? coefficient.ci_low! * scale * xPoints : null;
  const ciHigh = hasCi ? coefficient.ci_high! * scale * xPoints : null;
  const bounds: [number, number] | null = ciLow != null && ciHigh != null ? [ciLow, ciHigh] : null;

  const isZeroExposure = xPoints === 0;
  const digits = isZeroExposure ? (kind === "share" ? 2 : kind === "position" || kind === "length" ? 4 : 2)
    : estimateDigits(kind, delta, bounds);
  const zeroText = (0).toFixed(digits);
  const deltaFormatted = isZeroExposure ? withCountUnit(zeroText, kind) : withCountUnit(signed(delta, digits), kind);
  const ciText = bounds
    ? isZeroExposure
      ? withCountUnit(`[${zeroText}, ${zeroText}]`, kind)
      : withCountUnit(`[${signed(bounds[0], digits)}, ${signed(bounds[1], digits)}]`, kind)
    : null;

  const perPointText = perPointReading(outcome, coefficient, {
    depvar_kind: response.design.depvar_kind ?? kind,
    result: { suppressed },
  });

  const sdPerPoint = !suppressed ? standardizedEffect(coefficient.coef, response.result.depvar_within_std) : null;
  const sdDelta = sdPerPoint == null ? null : sdPerPoint * xPoints;
  let sdText: string | null = null;
  if (sdDelta != null && Number.isFinite(sdDelta)) {
    if (isZeroExposure) {
      sdText = "0.00 个标准差";
    } else {
      const sdBounds: [number, number] | null = hasCi && response.result.depvar_within_std
        ? [
          standardizedEffect(coefficient.ci_low!, response.result.depvar_within_std)! * xPoints,
          standardizedEffect(coefficient.ci_high!, response.result.depvar_within_std)! * xPoints,
        ]
        : null;
      const sdDigits = standardizedDigits(sdDelta, sdBounds);
      sdText = `${signed(sdDelta, sdDigits)} 个标准差`;
    }
  }

  return {
    tauPercent: clampedTau,
    wPercentText: formatPercent(safeW),
    xPoints,
    xText: formatPercent(x),
    perPointText,
    delta,
    deltaText: deltaFormatted,
    ciLow,
    ciHigh,
    ciText,
    sdDelta,
    sdText,
    suppressed,
  };
}

export function TariffDeltaSlider({ outcome, response, examples, metricLabel }: TariffDeltaSliderProps) {
  const titleId = useId();
  const sliderId = useId();
  const [tauPercent, setTauPercent] = useState<number>(DEFAULT_TAU_PERCENT);

  const coefficient = headlineCoefficient(response);
  const example = selectDeltaSliderExample(examples);
  if (!coefficient || !example) return null;

  const lags = response.design.spec?.x_lags;
  const twoYears = Boolean(response.result.cumulative)
    && (lags == null || (lags.length === 2 && lags.includes(0) && lags.includes(1)));
  const calc = computeTariffDelta({ outcome, response, coefficient, w: example.w, tauPercent });

  return (
    <div className="tariff-delta-slider" role="region" aria-labelledby={titleId}>
      <div className="tds-head">
        <h4 id={titleId} className="tds-title">税率情景试算（基于本步已估线性模型）</h4>
        <span className="tds-target">{example.label} · 首年对美出口份额 w = {calc.wPercentText}%</span>
      </div>

      <div className="tds-controls">
        <div className="tds-slider-wrap">
          <label htmlFor={sliderId}>试算税率 τ</label>
          <input
            id={sliderId}
            type="range"
            min={MIN_TAU_PERCENT}
            max={MAX_TAU_PERCENT}
            step={1}
            value={tauPercent}
            aria-label="试算税率 τ（%）"
            aria-valuetext={`${tauPercent}%`}
            onChange={(event) => setTauPercent(Number(event.target.value))}
          />
          <span className="tds-tau-val">{tauPercent}%</span>
        </div>

        <div className="tds-chips" role="group" aria-label="税率情景快捷值">
          {PRESET_TAU_PERCENTS.map((preset) => (
            <button
              key={preset}
              type="button"
              className="tds-chip"
              aria-pressed={tauPercent === preset}
              onClick={() => setTauPercent(preset)}
            >
              {preset === DEFAULT_TAU_PERCENT ? `${preset}% 默认` : `${preset}%`}
            </button>
          ))}
          <button
            type="button"
            className="tds-reset"
            disabled={tauPercent === DEFAULT_TAU_PERCENT}
            onClick={() => setTauPercent(DEFAULT_TAU_PERCENT)}
          >
            恢复 {DEFAULT_TAU_PERCENT}%
          </button>
        </div>
      </div>

      <div className="tds-readout" role="status" aria-live="polite">
        <p className="tds-main">
          X = w × τ = {calc.wPercentText}% × {calc.tauPercent}% = <b>{calc.xText} 个百分点</b>
          {" → "}
          {twoYears ? "第二年起" : ""}
          {metricLabel ? `${metricLabel}` : "Y"} 模型隐含 ΔY：<strong>{calc.deltaText}</strong>
          {calc.sdText ? `（约 ${calc.sdText}）` : ""}
        </p>
        {calc.suppressed ? (
          <p className="tds-ci">推断受限：当前仅展示线性点换算，不显示 95% 区间。</p>
        ) : calc.ciText ? (
          <p className="tds-ci">
            线性换算 95% 区间：{calc.ciText}（单点斜率：{calc.perPointText} / 每高 1 个百分点 X）
          </p>
        ) : null}
        <p className="tds-caveat">
          基于本步默认线性模型的当期＋滞后合计系数做局部线性换算（不改变已保存结果，非一般均衡预测）；换算使用未四舍五入的完整系数精度，与上方按两位显示系数手算的结果可能存在微小舍入差。
        </p>
      </div>
    </div>
  );
}
