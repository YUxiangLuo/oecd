/**
 * Step 10 exposure-only interactive tariff rate (τ) slider.
 * Pure client-side React state: explores X = w × τ without spoiling Steps 11–14 regression β̂
 * or altering the saved τ = 25% report material.
 */
import { useId, useState } from "react";
import { stripNegativeZero } from "../../../format";
import { countryLabel, sectorLabel } from "../../../viz";
import "./tariff-exposure-slider.css";

const MIN_TAU_PERCENT = 0;
const MAX_TAU_PERCENT = 60;
const PRESET_TAU_PERCENTS = [0, 10, 25, 40, 60] as const;

export interface TariffExposureSliderProps {
  country: string;
  industry: string;
  /** Optional override for the displayed country name; defaults to countryLabel(country). */
  countryName?: string;
  /** Optional override for the displayed industry name; defaults to sectorLabel(industry). */
  industryName?: string;
  /** First-year export share to the USA (0..1). */
  w: number;
  /** Whether the selected country is taxed in the course scenario. */
  taxed: boolean;
  /** Whether the country's course tax status is actually known (false while overview is still loading/failed and τ = 0). */
  taxedKnown?: boolean;
  /** True for the tariff-imposing economy (USA), outside the regression sample. */
  isImposer?: boolean;
  /** True for non-goods industries (ICIO D–T), where course τ = 0. */
  isService?: boolean;
  /** Course default tariff rate in percent (default 25). */
  defaultTauPercent?: number;
  /** Optional 1-click helper to switch Step 10's worked example to Canada motor vehicles (CAN · C29). */
  onQuickSwitchToCanAuto?: () => void;
}

/** Decimals matching Step 10's workedNumbers: two, or two significant digits for a tiny positive share. */
function shownDecimals(share: number): number {
  const points = share * 100;
  return points > 0 && points < 0.005 ? Math.min(10, Math.ceil(-Math.log10(points)) + 1) : 2;
}

/** A shown decimal ("0.10", "25") as an integer and its number of decimals. */
function scaledDecimal(text: string): [bigint, number] {
  const [whole, fraction = ""] = text.split(".");
  return [BigInt(whole + fraction), fraction.length];
}

/** Whether the shown w (in %) times the shown τ (in %), rounded half up to the shown X's decimals, is the shown X. */
function productChecks(wText: string, tauText: string, xText: string): boolean {
  const [w, wScale] = scaledDecimal(wText);
  const [tau, tauScale] = scaledDecimal(tauText);
  const [x, xScale] = scaledDecimal(xText);
  const product = w * tau;
  const scale = wScale + tauScale + 2;
  if (scale <= xScale) return product * 10n ** BigInt(xScale - scale) === x;
  const unit = 10n ** BigInt(scale - xScale);
  const rounded = product / unit + (2n * (product % unit) >= unit ? 1n : 0n);
  return rounded === x;
}

/** Exact same hand-check precision rule as Step 10's workedNumbers(w, tau, x): e.g. 0.0985% × 25% -> "0.10% × 25% = 0.025". */
function formatWorkedProduct(w: number, tau: number, x: number): { w: string; x: string; xDecimals: number } {
  const wBase = shownDecimals(w);
  const xBase = shownDecimals(x);
  const wAt = (decimals: number) => stripNegativeZero((w * 100).toFixed(decimals));
  if (x === 0) return { w: w === 0 ? "0" : wAt(wBase), x: "0", xDecimals: 2 };
  const tauText = String(Number((tau * 100).toFixed(2)));
  for (let extra = 0; extra <= 12; extra += 1) {
    for (let wExtra = 0; wExtra <= extra; wExtra += 1) {
      const xDecimals = xBase + extra - wExtra;
      const shown = { w: wAt(wBase + wExtra), x: stripNegativeZero((x * 100).toFixed(xDecimals)), xDecimals };
      if (productChecks(shown.w, tauText, shown.x)) return shown;
    }
  }
  return { w: wAt(wBase), x: stripNegativeZero((x * 100).toFixed(xBase)), xDecimals: xBase };
}

function formatSharePercent(share: number): string {
  if (!Number.isFinite(share) || share === 0) return "0";
  return stripNegativeZero((share * 100).toFixed(shownDecimals(share)));
}

export interface ExposureWhatIfResult {
  tauPercent: number;
  wPercentText: string;
  xPoints: number;
  xText: string;
  courseTauPercent: number;
  courseXPoints: number;
  courseXText: string;
  deltaPoints: number;
  deltaText: string;
  fillPercent: number;
  refPercent: number;
}

/** Pure helper computing simulated X = w × τ (percentage points) against the course baseline. */
export function computeExposureWhatIf({
  w,
  tauPercent,
  taxed,
  defaultTauPercent = 25,
}: {
  w: number;
  tauPercent: number;
  taxed: boolean;
  defaultTauPercent?: number;
}): ExposureWhatIfResult {
  const safeW = Number.isFinite(w) && w > 0 ? w : 0;
  const clampedTau = Math.max(MIN_TAU_PERCENT, Math.min(MAX_TAU_PERCENT, Math.round(tauPercent)));
  const courseTauPercent = taxed ? defaultTauPercent : 0;
  const tau = clampedTau / 100;
  const courseTau = courseTauPercent / 100;
  const x = safeW * tau;
  const courseX = safeW * courseTau;
  const current = formatWorkedProduct(safeW, tau, x);
  const course = formatWorkedProduct(safeW, courseTau, courseX);
  const xPoints = x * 100;
  const courseXPoints = courseX * 100;
  const deltaPoints = xPoints - courseXPoints;
  const deltaDecimals = Math.max(current.xDecimals, course.xDecimals, shownDecimals(Math.abs(x - courseX)));
  const deltaAbs = stripNegativeZero(Math.abs(deltaPoints).toFixed(deltaDecimals));
  const deltaText = Math.abs(deltaPoints) < 1e-12 ? "0" : `${deltaPoints > 0 ? "+" : "-"}${deltaAbs}`;
  return {
    tauPercent: clampedTau,
    wPercentText: current.w,
    xPoints,
    xText: current.x,
    courseTauPercent,
    courseXPoints,
    courseXText: course.x,
    deltaPoints,
    deltaText,
    fillPercent: (clampedTau / MAX_TAU_PERCENT) * 100,
    refPercent: (courseTauPercent / MAX_TAU_PERCENT) * 100,
  };
}

export function TariffExposureSlider({
  country,
  industry,
  countryName,
  industryName,
  w,
  taxed,
  taxedKnown = true,
  isImposer = false,
  isService = false,
  defaultTauPercent = 25,
  onQuickSwitchToCanAuto,
}: TariffExposureSliderProps) {
  const titleId = useId();
  const sliderId = useId();
  const [tauPercent, setTauPercent] = useState<number>(defaultTauPercent);
  const displayCountry = countryName ?? countryLabel(country);
  const displayIndustry = industryName ?? sectorLabel(industry);
  const zeroShare = !Number.isFinite(w) || w <= 0;
  const disabled = isImposer || isService || zeroShare;
  const resetTauPercent = taxed ? defaultTauPercent : 0;
  const calc = computeExposureWhatIf({
    w: disabled ? 0 : w,
    tauPercent: disabled ? 0 : tauPercent,
    taxed: !disabled && taxed,
    defaultTauPercent,
  });

  const disabledReason = isImposer
    ? `${displayCountry}是加征关税的一方，按定义 X = 0 且不进入回归样本，不参与税率试算。`
    : isService
      ? `${displayIndustry}属于非货物行业（服务业），课程设定仅对货物行业（A–C）加征关税，τ 固定为 0%。`
      : zeroShare
        ? `${displayCountry} · ${displayIndustry}的首年对美出口份额 w = 0%，无论 τ 取何值，X = w × τ 恒为 0 个百分点。`
        : null;

  return (
    <section className="tariff-exposure-slider" aria-labelledby={titleId}>
      <div className="tes-head">
        <h4 id={titleId} className="tes-title">税率试算：调整税率 τ，观察关税暴露 X = w × τ</h4>
        <span className="tes-badge">仅试算 X = w × τ（不改动已保存的 τ = {defaultTauPercent}% 报告材料）</span>
      </div>
      <p className="tes-target">
        试算对象：<b>{displayCountry}</b> · <b>{displayIndustry}</b>（首年对美出口份额 w = {disabled ? formatSharePercent(Number.isFinite(w) && w > 0 ? w : 0) : calc.wPercentText}%）
      </p>

      {disabledReason ? (
        <p className="tes-note" role="status">
          {disabledReason}
          {onQuickSwitchToCanAuto && (
            <button type="button" className="tes-switch-btn" onClick={onQuickSwitchToCanAuto}>
              切换到 CAN 汽车业试算
            </button>
          )}
        </p>
      ) : !taxed && taxedKnown ? (
        <p className="tes-note tes-note--info" role="note">
          {displayCountry}在课程默认情景中未被加税（课程默认 τ = 0%，X = 0）；以下滑块用于情景试算：若对其加征 τ%，对应的 X = w × τ 为多少。
        </p>
      ) : null}

      <div className="tes-controls">
        <div className="tes-slider-row">
          <label htmlFor={sliderId}>试算加征税率 τ</label>
          <input
            id={sliderId}
            type="range"
            min={MIN_TAU_PERCENT}
            max={MAX_TAU_PERCENT}
            step={1}
            value={disabled ? 0 : tauPercent}
            disabled={disabled}
            aria-label="试算加征税率 τ（%）"
            aria-valuetext={`${disabled ? 0 : tauPercent}%`}
            onChange={(event) => setTauPercent(Number(event.target.value))}
          />
          <span className="tes-tau-val">{disabled ? 0 : tauPercent}%</span>
        </div>

        <div className="tes-chips" role="group" aria-label="快捷税率">
          {PRESET_TAU_PERCENTS.map((preset) => (
            <button
              key={preset}
              type="button"
              className="tes-chip"
              disabled={disabled}
              aria-pressed={!disabled && tauPercent === preset}
              onClick={() => setTauPercent(preset)}
            >
              {taxed && preset === defaultTauPercent ? `${preset}% 默认` : `${preset}%`}
            </button>
          ))}
          <button
            type="button"
            className="tes-reset"
            disabled={disabled || tauPercent === resetTauPercent}
            onClick={() => setTauPercent(resetTauPercent)}
          >
            {taxed ? `恢复 ${defaultTauPercent}%` : "恢复 0%（课程默认）"}
          </button>
        </div>
      </div>

      {!disabled && (
        <div className="tes-readout" role="status" aria-live="polite">
          <p className="tes-formula">
            X = w × τ = {calc.wPercentText}% × {calc.tauPercent}% = <strong>{calc.xText} 个百分点</strong>
          </p>
          <p className="tes-compare">
            课程默认（τ = {calc.courseTauPercent}%）：X = {calc.courseXText} 个百分点 · 相对课程默认：{calc.deltaText} 个百分点
          </p>
          <div className="tes-bar-track" aria-hidden="true">
            <div className="tes-bar-fill" style={{ width: `${calc.fillPercent}%` }} />
            <span
              className="tes-bar-ref"
              style={{ left: `${calc.refPercent}%` }}
              title={`课程默认 τ = ${calc.courseTauPercent}%`}
            />
          </div>
        </div>
      )}
    </section>
  );
}
