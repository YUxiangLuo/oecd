import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ScrollableRegion } from "../../a11y";
import { percentagePoints, stripNegativeZero } from "../../format";
import { useAsync } from "../../labs/shared";
import { YEAR_2020_NOTE } from "../../labs/steps/viz/scaffold";
import { GENERATED_DATA_NOTE, REGRESSION_LESSONS } from "../../regression-lessons";
import { useMeasuredWidth } from "../../table-aids";
import type { RegressionOutcome } from "../../types";
import { userFacingRequestError } from "../../user-facing-error";
import { useHoverTip, type TipLine } from "../hover";
import { niceDomain } from "../nice-ticks";
import { CAT, CAT_TEXT, countryLabel, sectorLabel } from "../shared";
import { GroupChangeChart, spreadLabels, svgTextWidth, type GroupLine } from "./charts";
import { TAXED, TAXED_LATER, UNTAXED, ZERO_LINE } from "./palette";
import "./industry-trends.css";

/* ------------------------------------------------------------------ Types */

export type ObservedIndustryMetric =
  | "export_exposure_usa"
  | "gross_exports"
  | "FVA_share"
  | "3b_VA_GVC_C_share"
  | "PLv_GVC"
  | "weighted_degree";

export type ObservedPostWindow = "pre_covid" | "full";
export type SectorFilter = "all" | "goods" | "services";

export interface ObservedIndustryPoint {
  year: number;
  value: number | null;
}

export interface ObservedIndustryRow {
  industry: string;
  group: "goods" | "services";
  pre_mean: number | null;
  post_mean: number | null;
  delta: number | null;
  pct_change: number | null;
  rank_value: number | null;
  series: ObservedIndustryPoint[];
  has_negative_sva: boolean;
  excluded_reason: string | null;
}

export interface ObservedIndustryTrendsResponse {
  data_kind: "observed_oecd_icio";
  disclaimer: string;
  country: string;
  scope: "global_named" | "country";
  metric: ObservedIndustryMetric;
  metric_label: string;
  unit: string;
  delta_unit: "pp" | "pct_change" | "length";
  years: number[];
  pre_years: number[];
  post_years: number[];
  post_window: ObservedPostWindow;
  pre_covid_supported: boolean;
  covid_year: number | null;
  included_country_count: number;
  excluded_countries: string[];
  unavailable_reason: string | null;
  default_trend_industries: string[];
  summary: {
    goods_pre: number | null;
    goods_post: number | null;
    goods_delta: number | null;
    goods_pct_change: number | null;
    services_pre: number | null;
    services_post: number | null;
    services_delta: number | null;
    services_pct_change: number | null;
    valid_industries: number;
    excluded_industries: number;
    negative_sva_count: number;
    negative_sva_notes: string[];
  };
  industries: ObservedIndustryRow[];
}

export interface TeachingIndustryChangePoint {
  year: number;
  change: number | null;
}

export interface TeachingIndustryOutcomeStats {
  pre_mean: number | null;
  post_mean: number | null;
  last_value: number | null;
  delta_post: number | null;
  delta_last: number | null;
  series: TeachingIndustryChangePoint[];
}

export interface TeachingIndustryRow {
  industry: string;
  group: "goods" | "services";
  n_countries: number;
  mean_w: number | null;
  mean_x_last: number | null;
  outcomes: Record<RegressionOutcome, TeachingIndustryOutcomeStats>;
}

export interface TeachingIndustriesResponse {
  version: string;
  data_kind: "simulated_teaching_v13";
  disclaimer: string;
  generated_data_note: string;
  country: string | null;
  country_wave: number | null;
  country_taxed: boolean | null;
  country_start_year: number | null;
  industry_scope: "taxed_countries" | "all_sample" | "country";
  years: number[];
  pre_years: number[];
  post_years: number[];
  policy_year: number;
  policy_years: number[];
  excluded_note: string;
  sample: {
    countries: number;
    taxed_countries: number;
    untaxed_countries: number;
    first_wave_countries: number;
    second_wave_countries: number;
    industries: number;
    goods_industries: number;
    services_industries: number;
  };
  outcome_meta: Record<RegressionOutcome, { key: string; label: string; kind: string; unit: string }>;
  summary: Record<
    RegressionOutcome,
    {
      goods_delta_post: number | null;
      services_delta_post: number | null;
      goods_minus_services_post: number | null;
      goods_delta_last: number | null;
      services_delta_last: number | null;
      goods_minus_services_last: number | null;
    }
  >;
  sector_group_trends: Record<RegressionOutcome, Record<string, TeachingIndustryChangePoint[]>>;
  industries: TeachingIndustryRow[];
}

export interface ObservedIndustryTrendsCardProps {
  /** Available named ISO3 economies (ROW filtered out if present). */
  availableCountries: readonly string[];
  /** Fetcher bound to GET /api/indicators/industry-trends. */
  fetchTrends: (
    params: { country: string; metric: ObservedIndustryMetric; postWindow: ObservedPostWindow },
    signal?: AbortSignal,
  ) => Promise<ObservedIndustryTrendsResponse>;
  /** Currently chosen example country in Step 10 (enables the "同步例子国" quick chip). */
  exampleCountry?: string | null;
  /** Optional callback when a student clicks "设为例子行业" from the readings table or trend list. */
  onSelectIndustry?: (industry: string) => void;
}

export interface TeachingIndustryExposureChartProps {
  data: TeachingIndustriesResponse;
  /** Default visible count before expand (default 15). */
  limit?: number;
  /** Invoked when a student clicks or presses Enter on an industry row. */
  onSelectIndustry?: (industry: string) => void;
}

export interface TeachingIndustryTrendsPanelProps {
  outcome: RegressionOutcome;
  /** Lazy fetcher bound to GET /api/regression/teaching-industries. Only called while mounted. */
  fetchTeachingIndustries: (country?: string, signal?: AbortSignal) => Promise<TeachingIndustriesResponse>;
  /** Step 10's example country (e.g. "CAN" or "USA"). */
  exampleCountry?: string | null;
  /** Multiplier from stored Y units to displayed units (defaults to 100 for shares, 1 for length/network). */
  levelScale?: number;
  /** Display unit (defaults to Step 11–14 lesson unit; preserves Step 14 模拟分数单位). */
  unit?: string;
  /** Optional jump callback back to Step 10's observed OECD ICIO card. */
  onGoStepTen?: () => void;
}

/* ---------------------------------------------------------------- Helpers */

const GOODS_COLOR = TAXED;
const SERVICES_COLOR = "#2f6db5";
const MAX_TREND_SERIES = 5;
const LINE_DASHES: (string | undefined)[] = [undefined, "6 3", "2 2", "8 3 2 3", "4 4"];

const OBSERVED_METRICS: readonly { key: ObservedIndustryMetric; label: string }[] = [
  { key: "export_exposure_usa", label: "对美出口占比（%）" },
  { key: "gross_exports", label: "总出口额变化率（%）" },
  { key: "FVA_share", label: "外国增加值项占比（%）" },
  { key: "3b_VA_GVC_C_share", label: "复杂 GVC 生产份额（%）" },
  { key: "PLv_GVC", label: "前向 GVC 段长度（长度单位）" },
  { key: "weighted_degree", label: "网络加权总度变化率（%）" },
];

const QUICK_COUNTRIES: readonly { code: string; short: string }[] = [
  { code: "CHN", short: "中国" },
  { code: "GLOBAL", short: "全球汇总" },
  { code: "VNM", short: "越南" },
  { code: "CAN", short: "加拿大" },
  { code: "MEX", short: "墨西哥" },
  { code: "DEU", short: "德国" },
  { code: "USA", short: "美国" },
];

const OBSERVED_BADGE_TEXT = "OECD ICIO 真实观测（2016–2020）· 描述性历史，非因果估计";
const SIMULATED_BADGE_TEXT = "课程模拟数据（v13）· 仅用于回归教学，非真实统计";
const DEFAULT_OBSERVED_DISCLAIMER =
  "数据来自 OECD ICIO（2023 版，2016–2020 现价），反映实际历史变动；混入了关税摩擦、汇率、全球需求周期与 2020 年疫情冲击，仅供描述性观察，不能直接当作关税因果效应。";

function shortSector(code: string, maxChars = 11): string {
  const full = sectorLabel(code);
  const chars = [...full];
  return chars.length > maxChars ? `${chars.slice(0, maxChars - 1).join("")}…` : full;
}

function fmtSigned(value: number, digits: number, suffix = ""): string {
  const fixed = stripNegativeZero(Math.abs(value).toFixed(digits));
  if (fixed === "0" || /^0\.0+$/.test(fixed)) return `0${suffix ? ` ${suffix}` : ""}`;
  const sign = value > 0 ? "+" : "−";
  return `${sign}${fixed}${suffix ? ` ${suffix}` : ""}`;
}

function fmtObservedLevel(value: number | null, unit: string): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (unit === "%") return `${stripNegativeZero((value * 100).toFixed(1))}%`;
  if (unit === "百万美元") {
    const abs = Math.abs(value);
    if (abs >= 1000) return `${stripNegativeZero((value / 1000).toLocaleString("zh-CN", { maximumFractionDigits: 1 }))} 十亿美元`;
    return `${stripNegativeZero(value.toLocaleString("zh-CN", { maximumFractionDigits: 0 }))} 百万美元`;
  }
  return stripNegativeZero(value.toFixed(2));
}

function fmtObservedChange(value: number | null, deltaUnit: "pp" | "pct_change" | "length"): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (deltaUnit === "pp") return fmtSigned(value * 100, 1, "个百分点");
  if (deltaUnit === "pct_change") {
    const fixed = stripNegativeZero(Math.abs(value * 100).toFixed(1));
    if (fixed === "0" || fixed === "0.0") return "0%";
    return `${value > 0 ? "+" : "−"}${fixed}%`;
  }
  return fmtSigned(value, 2, "长度单位");
}

function fmtObservedChangeShort(value: number | null, deltaUnit: "pp" | "pct_change" | "length"): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (deltaUnit === "pp") return fmtSigned(value * 100, 1, "pp");
  if (deltaUnit === "pct_change") {
    const fixed = stripNegativeZero(Math.abs(value * 100).toFixed(1));
    if (fixed === "0" || fixed === "0.0") return "0%";
    return `${value > 0 ? "+" : "−"}${fixed}%`;
  }
  return fmtSigned(value, 2);
}

function observedAxisScale(deltaUnit: "pp" | "pct_change" | "length"): { factor: number; axisLabel: string; tickFmt: (v: number) => string } {
  if (deltaUnit === "pp") {
    return {
      factor: 100,
      axisLabel: "前后期均值变化（个百分点）",
      tickFmt: (v) => (v === 0 ? "0" : `${v > 0 ? "+" : "−"}${stripNegativeZero(Math.abs(v).toFixed(1))}`),
    };
  }
  if (deltaUnit === "pct_change") {
    return {
      factor: 100,
      axisLabel: "相对基期变化率（%）",
      tickFmt: (v) => (v === 0 ? "0%" : `${v > 0 ? "+" : "−"}${stripNegativeZero(Math.abs(v).toFixed(0))}%`),
    };
  }
  return {
    factor: 1,
    axisLabel: "前后期均值变化（长度单位）",
    tickFmt: (v) => (v === 0 ? "0" : `${v > 0 ? "+" : "−"}${stripNegativeZero(Math.abs(v).toFixed(2))}`),
  };
}

function symmetricAxis(values: number[]): { extent: number; ticks: number[] } {
  const maxAbs = Math.max(...values.map(Math.abs), 0.1);
  const { hi } = niceDomain(0, maxAbs * 1.08, 3);
  const extent = hi > 0 ? hi : 1;
  const half = extent / 2;
  return { extent, ticks: [-extent, -half, 0, half, extent] };
}

function yearSpanLabel(years: readonly number[]): string {
  if (!years.length) return "";
  return years.length === 1 ? `${years[0]} 年` : `${years[0]}–${years.at(-1)} 年`;
}

function teachingUnitFor(outcome: RegressionOutcome, customUnit?: string): { scale: number; unit: string; digits: number } {
  if (outcome === "trade" || outcome === "production") {
    return { scale: 100, unit: customUnit ?? "百分点", digits: 1 };
  }
  if (outcome === "length") {
    return { scale: 1, unit: customUnit ?? "长度单位", digits: 2 };
  }
  return { scale: 1, unit: customUnit ?? "模拟分数单位", digits: 0 };
}

function fmtTeachingDelta(value: number | null, scale: number, unit: string, digits: number): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return fmtSigned(value * scale, digits, unit);
}

/* ------------------------------------------- Observed Multi-Line SVG Chart */

function ObservedMultiLineChart({
  data,
  selectedIndustries,
}: {
  data: ObservedIndustryTrendsResponse;
  selectedIndustries: readonly string[];
}) {
  const { wrapRef, Tip, show, showNear, hide } = useHoverTip();
  const [activeYear, setActiveYear] = useState<number | null>(null);
  const years = data.years;

  const seriesList = useMemo(
    () =>
      selectedIndustries
        .map((code, index) => {
          const row = data.industries.find((item) => item.industry === code);
          if (!row) return null;
          return {
            code,
            label: sectorLabel(code),
            short: shortSector(code, 10),
            group: row.group,
            color: CAT[index % CAT.length],
            textColor: CAT_TEXT[index % CAT_TEXT.length],
            dash: LINE_DASHES[index % LINE_DASHES.length],
            points: row.series.filter((pt): pt is { year: number; value: number } => pt.value !== null && Number.isFinite(pt.value)),
            rawSeries: row.series,
          };
        })
        .filter((item): item is NonNullable<typeof item> => item !== null && item.points.length > 0),
    [data.industries, selectedIndustries],
  );

  useEffect(() => {
    setActiveYear(null);
    hide();
  }, [data, selectedIndustries, hide]);

  if (!seriesList.length || years.length < 2) {
    return <p className="muted" role="status">请至少选择一个有效行业以查看历年走势。</p>;
  }

  const allValues = seriesList.flatMap((line) => line.points.map((pt) => pt.value));
  const zeroBased = data.unit === "%" || data.unit === "百万美元";
  const axis = niceDomain(
    zeroBased ? Math.min(0, ...allValues) : Math.min(...allValues),
    Math.max(...allValues),
    4,
  );
  const width = 640;
  const height = 260;
  const padL = 68;
  const padR = 134;
  const padT = 30;
  const padB = 34;
  const spanY = axis.hi - axis.lo || 1;
  const x = (year: number) =>
    padL + ((year - years[0]) / Math.max(1, years.at(-1)! - years[0])) * (width - padL - padR);
  const y = (value: number) => padT + ((axis.hi - value) / spanY) * (height - padT - padB);

  const slots = spreadLabels(
    seriesList.map((line) => ({
      key: line.code,
      at: y(line.points.at(-1)!.value),
      size: 14,
    })),
    padT,
    height - padB,
  );

  const tickText = (tick: number) => {
    if (data.unit === "%") {
      const pct = tick * 100;
      const whole = Math.abs(Math.round(pct) - pct) < 1e-6;
      return `${stripNegativeZero(pct.toFixed(whole ? 0 : 1))}%`;
    }
    if (data.unit === "百万美元") {
      if (Math.abs(axis.hi) >= 10000) return `${stripNegativeZero((tick / 1000).toFixed(0))}B`;
      return stripNegativeZero(tick.toLocaleString("zh-CN", { maximumFractionDigits: 0 }));
    }
    return stripNegativeZero(tick.toFixed(2));
  };

  const linesForYear = (year: number): TipLine[] => [
    ["", `${data.country === "GLOBAL" ? "全球汇总" : countryLabel(data.country)} · ${year} 年`],
    ...seriesList.map((line): TipLine => {
      const pt = line.rawSeries.find((item) => item.year === year);
      return [line.label, fmtObservedLevel(pt?.value ?? null, data.unit), line.color];
    }),
  ];

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = activeYear === null ? -1 : years.indexOf(activeYear);
    let next: number | undefined;
    if (event.key === "ArrowRight") next = years[Math.min(years.length - 1, idx + 1)];
    else if (event.key === "ArrowLeft") next = years[idx <= 0 ? years.length - 1 : idx - 1];
    else if (event.key === "Home") next = years[0];
    else if (event.key === "End") next = years.at(-1);
    else if (event.key === "Escape") {
      setActiveYear(null);
      hide();
      return;
    }
    if (next === undefined) return;
    event.preventDefault();
    setActiveYear(next);
    showNear(event.currentTarget.querySelector(`rect[data-year="${next}"]`) ?? event.currentTarget, linesForYear(next));
  };

  const has2018 = years.includes(2018);
  const covidYear = data.covid_year != null && years.includes(data.covid_year) ? data.covid_year : null;

  return (
    <div ref={wrapRef} className="hover-wrap">
      <div
        className="chart-focus"
        role="group"
        tabIndex={0}
        aria-label={`${data.metric_label}多行业 ${years[0]}–${years.at(-1)} 年走势图；按左右方向键逐年读数，Esc 关闭`}
        onKeyDown={onKeyDown}
        onBlur={() => {
          setActiveYear(null);
          hide();
        }}
        onMouseLeave={() => {
          setActiveYear(null);
          hide();
        }}
      >
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`多行业 ${data.metric_label}历年走势`} style={{ display: "block", width: "100%", maxWidth: 760, height: "auto" }}>
          {covidYear !== null && (
            <g data-covid-marker={covidYear}>
              <rect
                x={Math.max(padL, x(covidYear) - 18)}
                y={padT}
                width={Math.min(36, width - padR - Math.max(padL, x(covidYear) - 18) + 8)}
                height={height - padT - padB}
                fill="#f2f4f8"
              />
              <line
                x1={x(covidYear)}
                x2={x(covidYear)}
                y1={padT}
                y2={height - padB}
                stroke="#8c95a6"
                strokeWidth={1}
                strokeDasharray="2 3"
              />
              <text x={x(covidYear) - 4} y={padT - 6} textAnchor="end" fontSize={10} fill="#5a6273">
                {covidYear} 疫情年
              </text>
            </g>
          )}
          {axis.ticks.map((tick) => (
            <g key={tick}>
              <line x1={padL} x2={width - padR} y1={y(tick)} y2={y(tick)} stroke={tick === 0 ? "#8a92a3" : "#eef0f5"} />
              <text x={padL - 8} y={y(tick)} dominantBaseline="middle" textAnchor="end" fontSize={10.5} fill="#596173">
                {tickText(tick)}
              </text>
            </g>
          ))}
          {has2018 && (
            <g data-tariff-marker="2018">
              <line x1={x(2018)} x2={x(2018)} y1={padT - 8} y2={height - padB} stroke="#3a4050" strokeWidth={1.2} strokeDasharray="4 4" />
              <text x={x(2018) + 5} y={padT - 12} fontSize={10.5} fill="#2c3240">
                2018 关税摩擦起点
              </text>
            </g>
          )}
          {years.map((yr) => (
            <text key={yr} x={x(yr)} y={height - 12} textAnchor="middle" fontSize={11} fill="#4b5263">
              {yr}
            </text>
          ))}
          {seriesList.map((line) => {
            const pathD = line.points.map((pt, i) => `${i ? "L" : "M"}${x(pt.year)},${y(pt.value)}`).join(" ");
            return (
              <g key={line.code} data-industry-line={line.code}>
                <path d={pathD} fill="none" stroke={line.color} strokeWidth={2.3} strokeDasharray={line.dash} />
                {line.points.map((pt) => (
                  <circle key={pt.year} cx={x(pt.year)} cy={y(pt.value)} r={3.3} fill={line.color}>
                    <title>{`${line.label} ${pt.year} 年：${fmtObservedLevel(pt.value, data.unit)}`}</title>
                  </circle>
                ))}
                <text
                  x={x(line.points.at(-1)!.year) + 8}
                  y={slots[line.code]}
                  dominantBaseline="middle"
                  fontSize={11}
                  fontWeight={600}
                  fill={line.textColor}
                >
                  {svgTextWidth(line.short, 11) > padR - 12 ? line.code : line.short}
                  <title>{line.label}</title>
                </text>
              </g>
            );
          })}
          {activeYear !== null && (
            <line
              x1={x(activeYear)}
              x2={x(activeYear)}
              y1={padT}
              y2={height - padB}
              stroke="#1f2430"
              strokeDasharray="3 3"
              pointerEvents="none"
            />
          )}
          {years.map((yr, index) => {
            const lo = index === 0 ? padL : (x(years[index - 1]) + x(yr)) / 2;
            const hi = index === years.length - 1 ? width - padR : (x(yr) + x(years[index + 1])) / 2;
            return (
              <rect
                key={`hit-${yr}`}
                data-year={yr}
                x={lo}
                y={padT}
                width={Math.max(1, hi - lo)}
                height={height - padT - padB}
                fill="transparent"
                onMouseMove={(event) => {
                  setActiveYear(yr);
                  show(event, linesForYear(yr));
                }}
              />
            );
          })}
        </svg>
      </div>
      {Tip}
    </div>
  );
}

/* ------------------------------------------- Observed Diverging Bar Chart */

function ObservedDivergingBars({
  data,
  rows,
  selectedTrends,
  limit,
  expanded,
  onToggleExpand,
  onToggleTrend,
}: {
  data: ObservedIndustryTrendsResponse;
  rows: readonly ObservedIndustryRow[];
  selectedTrends: readonly string[];
  limit: number;
  expanded: boolean;
  onToggleExpand: () => void;
  onToggleTrend: (industry: string) => void;
}) {
  const { wrapRef, Tip, show, showFor, hide } = useHoverTip();
  const [measure, measured] = useMeasuredWidth<HTMLDivElement>();
  const [activeCode, setActiveCode] = useState<string | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const nodeRefs = useRef<(SVGGElement | null)[]>([]);

  useEffect(() => {
    hide();
  }, [data, rows, expanded, hide]);

  const valid = rows.filter((row) => row.rank_value !== null);
  const limited = !expanded && valid.length > limit;
  const shown = limited ? valid.slice(0, limit) : valid;

  if (!shown.length) {
    return <p className="muted" role="status">当前筛选条件下没有可计算前后期变化的行业。</p>;
  }

  const axisMeta = observedAxisScale(data.delta_unit);
  const scaledValues = shown.map((row) => (row.rank_value ?? 0) * axisMeta.factor);
  const { extent, ticks } = symmetricAxis(scaledValues);

  const width = measured > 0 ? Math.round(Math.min(1060, Math.max(580, measured))) : 640;
  const labelW = 148;
  const valueRoom = 68;
  const rowH = 22;
  const barH = 12;
  const padT = 8;
  const axisH = 34;
  const plotW = width - labelW - valueRoom;
  const zeroX = labelW + plotW / 2;
  const halfW = plotW / 2;
  const xPos = (scaled: number) => zeroX + (scaled / extent) * halfW;
  const height = padT + shown.length * rowH + axisH;

  const remembered = shown.findIndex((row) => row.industry === activeCode);
  const activeIndex = remembered >= 0 ? remembered : 0;

  const tipLinesFor = (row: ObservedIndustryRow): TipLine[] => {
    const pinned = selectedTrends.includes(row.industry);
    const lines: TipLine[] = [
      ["", `${sectorLabel(row.industry)}（${row.group === "goods" ? "货物 A–C" : "服务/非货物 D–T"}）`],
      [`基期均值（${yearSpanLabel(data.pre_years)}）`, fmtObservedLevel(row.pre_mean, data.unit)],
      [`后期均值（${yearSpanLabel(data.post_years)}）`, fmtObservedLevel(row.post_mean, data.unit)],
      [
        "前后变化",
        fmtObservedChange(row.rank_value, data.delta_unit),
        row.group === "goods" ? GOODS_COLOR : SERVICES_COLOR,
      ],
    ];
    if (data.delta_unit === "pct_change" && row.delta !== null) {
      lines.push(["绝对变化", fmtObservedLevel(row.delta, data.unit)]);
    }
    if (data.metric === "3b_VA_GVC_C_share" && row.has_negative_sva) {
      lines.push(["数据提示", "含负增加值年份（见折算说明）"]);
    }
    lines.push(["走势对比", pinned ? "已在多行业走势中（点击移出）" : `点击加入多行业走势（${selectedTrends.length}/${MAX_TREND_SERIES}）`]);
    return lines;
  };

  const onKeyDown = (event: KeyboardEvent, index: number, code: string) => {
    let next: number | undefined;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") next = Math.min(shown.length - 1, index + 1);
    else if (event.key === "ArrowUp" || event.key === "ArrowLeft") next = Math.max(0, index - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = shown.length - 1;
    else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onToggleTrend(code);
      return;
    }
    if (next === undefined) return;
    event.preventDefault();
    setActiveCode(shown[next].industry);
    nodeRefs.current[next]?.focus();
  };

  return (
    <div ref={wrapRef} className="hover-wrap">
      <div className="ind-trends-legend" aria-hidden="true">
        <span>
          <i style={{ background: GOODS_COLOR }} />
          货物行业（A–C）
        </span>
        <span>
          <i style={{ background: SERVICES_COLOR }} />
          服务与非货物（D–T）
        </span>
        <span>零线右增左减 · 点击或回车加入「多行业历年走势」</span>
      </div>
      <div ref={measure}>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="group"
          aria-label={`${data.country === "GLOBAL" ? "全球汇总" : countryLabel(data.country)} ${data.metric_label}各行业前后期变化排行，共显示 ${shown.length} 个行业`}
          style={{ display: "block", width: "100%", maxWidth: width, height: "auto" }}
        >
          <g aria-hidden="true">
            {ticks.map((tick) => {
              const tx = xPos(tick);
              return (
                <g key={tick}>
                  <line
                    x1={tx}
                    x2={tx}
                    y1={padT}
                    y2={padT + shown.length * rowH}
                    stroke={tick === 0 ? ZERO_LINE : "#eceef4"}
                    strokeWidth={tick === 0 ? 1.2 : 1}
                  />
                  <text x={tx} y={padT + shown.length * rowH + 14} textAnchor="middle" fontSize={10} fill="#5f6677">
                    {axisMeta.tickFmt(tick)}
                  </text>
                </g>
              );
            })}
            <text x={labelW + plotW / 2} y={height - 4} textAnchor="middle" fontSize={10.5} fill="#5f6677">
              {axisMeta.axisLabel}
            </text>
          </g>
          {shown.map((row, index) => {
            const scaled = (row.rank_value ?? 0) * axisMeta.factor;
            const yTop = padT + index * rowH;
            const xEnd = xPos(scaled);
            const barX = Math.min(zeroX, xEnd);
            const barW = Math.max(Math.abs(xEnd - zeroX), 1.5);
            const color = row.group === "goods" ? GOODS_COLOR : SERVICES_COLOR;
            const pinned = selectedTrends.includes(row.industry);
            const tag = row.group === "goods" ? "[货]" : "[服]";
            return (
              <g
                key={row.industry}
                data-industry={row.industry}
                data-group={row.group}
                data-pinned={pinned ? "true" : undefined}
                ref={(node) => {
                  nodeRefs.current[index] = node;
                }}
                role="graphics-symbol"
                className="ind-trends-bar-row"
                tabIndex={index === activeIndex ? 0 : -1}
                aria-label={`${sectorLabel(row.industry)}（${row.group === "goods" ? "货物" : "服务与非货物"}）：${fmtObservedChange(row.rank_value, data.delta_unit)}${pinned ? "，已在走势对比中" : ""}；按回车切换走势对比`}
                onClick={() => onToggleTrend(row.industry)}
                onMouseMove={(event) => show(event, tipLinesFor(row))}
                onMouseLeave={hide}
                onKeyDown={(event) => onKeyDown(event, index, row.industry)}
                onFocus={(event) => {
                  setActiveCode(row.industry);
                  setFocused(index);
                  showFor(event.currentTarget, tipLinesFor(row));
                }}
                onBlur={() => {
                  setFocused(null);
                  hide();
                }}
              >
                <rect
                  x={0}
                  y={yTop}
                  width={width}
                  height={rowH}
                  rx={4}
                  fill={pinned ? "#f2f6fd" : "transparent"}
                  stroke={focused === index ? "#3f3cd6" : "none"}
                  strokeWidth={1.5}
                />
                <text
                  x={labelW - 6}
                  y={yTop + rowH / 2 + 3.8}
                  textAnchor="end"
                  fontSize={11}
                  fontWeight={pinned ? 700 : 500}
                  fill="#2c3240"
                >
                  {`${pinned ? "★ " : ""}${shortSector(row.industry, 11)} ${tag}`}
                </text>
                <rect x={barX} y={yTop + (rowH - barH) / 2} width={barW} height={barH} rx={2} fill={color} />
                <text
                  x={width - valueRoom + 6}
                  y={yTop + rowH / 2 + 3.6}
                  fontSize={10.5}
                  fontWeight={600}
                  fill="#2c3240"
                  style={{ fontVariantNumeric: "tabular-nums" }}
                >
                  {fmtObservedChangeShort(row.rank_value, data.delta_unit)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
      {valid.length > limit && (
        <div className="ind-trends-actions">
          <button type="button" className="secondary" aria-expanded={expanded} onClick={onToggleExpand}>
            {expanded ? `只看变动幅度前 ${limit} 个行业` : `展开全部 ${valid.length} 个有效行业`}
          </button>
        </div>
      )}
      {Tip}
    </div>
  );
}

/* --------------------------------- Component 1: ObservedIndustryTrendsCard */

export function ObservedIndustryTrendsCard({
  availableCountries,
  fetchTrends,
  exampleCountry,
  onSelectIndustry,
}: ObservedIndustryTrendsCardProps) {
  const namedCountries = useMemo(
    () => availableCountries.filter((code) => code && code !== "ROW"),
    [availableCountries],
  );
  const defaultCountry = namedCountries.includes("CHN") ? "CHN" : "GLOBAL";

  const [country, setCountry] = useState<string>(defaultCountry);
  const [metric, setMetric] = useState<ObservedIndustryMetric>("export_exposure_usa");
  const [postWindow, setPostWindow] = useState<ObservedPostWindow>("pre_covid");
  const [sectorFilter, setSectorFilter] = useState<SectorFilter>("all");
  const [activeTab, setActiveTab] = useState<"ranking" | "trends">("ranking");
  const obsTabsId = useId();
  const obsTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const onObsTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const order = ["ranking", "trends"] as const;
    let nextIndex: number | null = null;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % order.length;
    else if (event.key === "ArrowLeft") nextIndex = (index - 1 + order.length) % order.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = order.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    setActiveTab(order[nextIndex]);
    obsTabRefs.current[nextIndex]?.focus();
  };
  const [expanded, setExpanded] = useState(false);
  const [selectedTrends, setSelectedTrends] = useState<string[]>([]);
  const [pinNotice, setPinNotice] = useState<string | null>(null);

  // If availableCountries changes (e.g. async meta load), keep current selection valid.
  useEffect(() => {
    if (country !== "GLOBAL" && namedCountries.length > 0 && !namedCountries.includes(country)) {
      setCountry(namedCountries.includes("CHN") ? "CHN" : "GLOBAL");
    }
  }, [country, namedCountries]);

  const requestKey = `observed-industry-trends:${country}:${metric}:${postWindow}`;
  const query = useAsync<ObservedIndustryTrendsResponse>(
    (signal) => fetchTrends({ country, metric, postWindow }, signal),
    [requestKey],
    { requestKey },
  );
  const data = query.status === "success" ? query.data : null;

  // Seed default trend sectors whenever country/metric payload refreshes.
  useEffect(() => {
    if (!data) return;
    setSelectedTrends(data.default_trend_industries.slice(0, MAX_TREND_SERIES));
    setExpanded(false);
    setPinNotice(null);
  }, [data]);

  const quickChips = useMemo(
    () => QUICK_COUNTRIES.filter((item) => item.code === "GLOBAL" || namedCountries.includes(item.code)),
    [namedCountries],
  );
  const canSyncExample =
    Boolean(exampleCountry) &&
    exampleCountry !== "ROW" &&
    exampleCountry !== country &&
    namedCountries.includes(exampleCountry!);

  const filteredIndustries = useMemo(() => {
    if (!data) return [];
    if (sectorFilter === "all") return data.industries;
    return data.industries.filter((row) => row.group === sectorFilter);
  }, [data, sectorFilter]);

  const validIndustries = useMemo(
    () => (data ? data.industries.filter((row) => row.rank_value !== null) : []),
    [data],
  );

  const toggleTrendIndustry = (code: string) => {
    setSelectedTrends((prev) => {
      if (prev.includes(code)) {
        setPinNotice(`已将 ${sectorLabel(code)} 移出多行业走势对比。`);
        return prev.filter((item) => item !== code);
      }
      if (prev.length >= MAX_TREND_SERIES) {
        setPinNotice(`最多同时对比 ${MAX_TREND_SERIES} 个行业，请先移出一个再添加 ${sectorLabel(code)}。`);
        return prev;
      }
      setPinNotice(`已将 ${sectorLabel(code)} 加入多行业走势对比（${prev.length + 1}/${MAX_TREND_SERIES}）。`);
      return [...prev, code];
    });
  };

  const scopeTitle =
    country === "GLOBAL"
      ? `全球 ${data?.included_country_count ?? namedCountries.length} 个具名经济体汇总`
      : countryLabel(country);

  const showYear2020Note = Boolean(
    data && data.years.includes(2020) && (postWindow === "full" || activeTab === "trends"),
  );

  return (
    <section className="reg-run-card observed-industry-trends-card" aria-label="真实世界对照：OECD ICIO 各行业变化趋势">
      <div className="ind-trends-head">
        <span className="reg-section-step">真实世界对照</span>
        <span className="ind-trends-badge observed">{OBSERVED_BADGE_TEXT}</span>
      </div>
      <h3>实际关税变化后，各行业真实走势怎样？</h3>
      <p className="muted teaching-data-note" role="note">
        {data?.disclaimer ?? DEFAULT_OBSERVED_DISCLAIMER}
      </p>

      <div className="ind-trends-quick-chips" role="group" aria-label="常用经济体快捷切换">
        {quickChips.map((item) => (
          <button
            key={item.code}
            type="button"
            className={`ind-trends-chip${country === item.code ? " active" : ""}`}
            aria-pressed={country === item.code}
            onClick={() => setCountry(item.code)}
          >
            {item.short}
          </button>
        ))}
        {canSyncExample && exampleCountry && (
          <button
            type="button"
            className="ind-trends-chip sync"
            onClick={() => setCountry(exampleCountry)}
          >
            同步例子国（{countryLabel(exampleCountry)}）
          </button>
        )}
      </div>

      <div className="ind-trends-controls">
        <label className="ind-trends-field">
          <span className="ind-trends-field-label">经济体范围</span>
          <select value={country} onChange={(event) => setCountry(event.target.value)} aria-label="经济体范围">
            <option value="GLOBAL">全球具名经济体汇总（不含 ROW）</option>
            {namedCountries.map((code) => (
              <option key={code} value={code}>
                {countryLabel(code)}
              </option>
            ))}
          </select>
        </label>

        <label className="ind-trends-field">
          <span className="ind-trends-field-label">真实观测指标</span>
          <select
            value={metric}
            onChange={(event) => setMetric(event.target.value as ObservedIndustryMetric)}
            aria-label="真实观测指标"
          >
            {OBSERVED_METRICS.map((item) => (
              <option key={item.key} value={item.key}>
                {item.label}
              </option>
            ))}
          </select>
        </label>

        <div className="ind-trends-field">
          <span className="ind-trends-field-label">对比窗口</span>
          <div className="ind-trends-segmented" role="group" aria-label="前后期对比窗口">
            <button
              type="button"
              aria-pressed={postWindow === "pre_covid"}
              onClick={() => setPostWindow("pre_covid")}
            >
              2018–2019（不含疫情年）
            </button>
            <button
              type="button"
              aria-pressed={postWindow === "full"}
              onClick={() => setPostWindow("full")}
            >
              2018–2020（含 2020 疫情年）
            </button>
          </div>
        </div>

        <div className="ind-trends-field">
          <span className="ind-trends-field-label">行业筛选</span>
          <div className="ind-trends-segmented" role="group" aria-label="行业类别筛选">
            {(
              [
                ["all", "全部"],
                ["goods", "货物 A–C"],
                ["services", "服务与非货物 D–T"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={sectorFilter === key}
                onClick={() => setSectorFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {query.status === "loading" && (
        <div className="reg-request-state" role="status" aria-busy="true">
          正在读取真实 OECD ICIO 行业变化趋势…
        </div>
      )}

      {query.status === "error" && (
        <div className="error-box" role="alert">
          {userFacingRequestError(query.error, "真实行业变化趋势读取失败")}{" "}
          <button type="button" className="secondary" onClick={query.retry}>
            重试
          </button>
        </div>
      )}

      {data && data.unavailable_reason && (
        <div className="ind-trends-unavailable" role="status">
          <p>{data.unavailable_reason}</p>
          <button type="button" className="secondary" onClick={() => setMetric("gross_exports")}>
            切换为总出口额变化率
          </button>
        </div>
      )}

      {data && !data.unavailable_reason && (
        <>
          <div className="ind-trends-summary-strip" aria-label="货物与服务行业整体变动摘要">
            <span className="ind-trends-summary-item">
              <i className="ind-trends-summary-dot" style={{ background: GOODS_COLOR }} aria-hidden="true" />
              <b>货物（A–C）：</b>
              {fmtObservedLevel(data.summary.goods_pre, data.unit)} → {fmtObservedLevel(data.summary.goods_post, data.unit)}
              （{fmtObservedChange(
                data.delta_unit === "pct_change" ? data.summary.goods_pct_change : data.summary.goods_delta,
                data.delta_unit,
              )}）
            </span>
            <span className="ind-trends-summary-item">
              <i className="ind-trends-summary-dot" style={{ background: SERVICES_COLOR }} aria-hidden="true" />
              <b>服务与非货物（D–T）：</b>
              {fmtObservedLevel(data.summary.services_pre, data.unit)} → {fmtObservedLevel(data.summary.services_post, data.unit)}
              （{fmtObservedChange(
                data.delta_unit === "pct_change" ? data.summary.services_pct_change : data.summary.services_delta,
                data.delta_unit,
              )}）
            </span>
          </div>

          <div className="ind-trends-tabs-row">
            <div className="ind-trends-segmented" role="tablist" aria-label="真实行业变化视图">
              <button
                ref={(node) => { obsTabRefs.current[0] = node; }}
                id={`${obsTabsId}-tab-ranking`}
                type="button"
                role="tab"
                aria-selected={activeTab === "ranking"}
                aria-controls={`${obsTabsId}-panel-ranking`}
                tabIndex={activeTab === "ranking" ? 0 : -1}
                onKeyDown={(event) => onObsTabKeyDown(event, 0)}
                onClick={() => setActiveTab("ranking")}
              >
                行业变动排行（{yearSpanLabel(data.pre_years)} → {yearSpanLabel(data.post_years)}）
              </button>
              <button
                ref={(node) => { obsTabRefs.current[1] = node; }}
                id={`${obsTabsId}-tab-trends`}
                type="button"
                role="tab"
                aria-selected={activeTab === "trends"}
                aria-controls={`${obsTabsId}-panel-trends`}
                tabIndex={activeTab === "trends" ? 0 : -1}
                onKeyDown={(event) => onObsTabKeyDown(event, 1)}
                onClick={() => setActiveTab("trends")}
              >
                多行业历年走势（{selectedTrends.length}）
              </button>
            </div>
            <span className="muted" style={{ fontSize: 12 }}>
              {scopeTitle}
              {data.scope === "global_named" && data.excluded_countries.length > 0
                ? `（已剔除 ${data.excluded_countries.join("、")}）`
                : ""}
            </span>
          </div>

          {activeTab === "ranking" && (
            <div id={`${obsTabsId}-panel-ranking`} role="tabpanel" aria-labelledby={`${obsTabsId}-tab-ranking`}>
              <ObservedDivergingBars
                data={data}
                rows={filteredIndustries}
                selectedTrends={selectedTrends}
                limit={10}
                expanded={expanded}
                onToggleExpand={() => setExpanded((value) => !value)}
                onToggleTrend={toggleTrendIndustry}
              />
              {pinNotice && (
                <p className="ind-trends-status" role="status">
                  {pinNotice}{" "}
                  {selectedTrends.length > 0 && (
                    <button
                      type="button"
                      className="secondary"
                      style={{ marginLeft: 6, padding: "2px 8px", fontSize: 12 }}
                      onClick={() => setActiveTab("trends")}
                    >
                      查看已选 {selectedTrends.length} 个行业走势 →
                    </button>
                  )}
                </p>
              )}
            </div>
          )}

          {activeTab === "trends" && (
            <div id={`${obsTabsId}-panel-trends`} role="tabpanel" aria-labelledby={`${obsTabsId}-tab-trends`}>
              <div className="ind-trends-selected-bar" role="group" aria-label="已选走势行业">
                {selectedTrends.map((code, index) => (
                  <span key={code} className="ind-trends-selected-pill">
                    <i
                      className="ind-trends-summary-dot"
                      style={{ background: CAT[index % CAT.length] }}
                      aria-hidden="true"
                    />
                    {sectorLabel(code)}
                    <button
                      type="button"
                      aria-label={`移出 ${sectorLabel(code)}`}
                      onClick={() => toggleTrendIndustry(code)}
                    >
                      ×
                    </button>
                  </span>
                ))}
                {selectedTrends.length < MAX_TREND_SERIES && (
                  <select
                    className="ind-trends-add-select"
                    aria-label="添加对比行业"
                    value=""
                    onChange={(event) => {
                      const picked = event.target.value;
                      if (picked) toggleTrendIndustry(picked);
                    }}
                  >
                    <option value="">+ 添加行业（最多 {MAX_TREND_SERIES} 个）</option>
                    {validIndustries
                      .filter((row) => !selectedTrends.includes(row.industry))
                      .map((row) => (
                        <option key={row.industry} value={row.industry}>
                          {sectorLabel(row.industry)}
                        </option>
                      ))}
                  </select>
                )}
                <button
                  type="button"
                  className="secondary"
                  style={{ padding: "3px 8px", fontSize: 12 }}
                  onClick={() => setSelectedTrends(data.default_trend_industries.slice(0, MAX_TREND_SERIES))}
                >
                  恢复默认行业
                </button>
              </div>
              <ObservedMultiLineChart data={data} selectedIndustries={selectedTrends} />
            </div>
          )}

          {showYear2020Note && (
            <p className="ind-trends-note" role="note">
              {YEAR_2020_NOTE}
            </p>
          )}
          {!data.pre_covid_supported && postWindow === "pre_covid" && (
            <p className="ind-trends-note" role="note">
              当前数据集不足 4 个年份，不含疫情年窗口与全部后期窗口一致。
            </p>
          )}
          {metric === "3b_VA_GVC_C_share" && data.metric === "3b_VA_GVC_C_share" && data.summary.negative_sva_count > 0 && (
            <p className="ind-trends-note" role="note">
              数据边界提示：所选范围内共有 {data.summary.negative_sva_count} 条负增加值（SVA &lt; 0）记录
              {data.summary.negative_sva_notes.length > 0
                ? `（如 ${data.summary.negative_sva_notes.slice(0, 3).join("、")}）`
                : ""}
              ；份额口径已排除负增加值行，不置零填充。
            </p>
          )}

          <details className="ind-trends-table-details">
            <summary>
              查看全部 {data.industries.length} 个行业读数与排除说明（有效 {data.summary.valid_industries} 个，未计入{" "}
              {data.summary.excluded_industries} 个）
            </summary>
            <ScrollableRegion className="table-wrap bounded-data-table" label="真实 OECD ICIO 行业变化读数表">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">行业</th>
                    <th scope="col" className="text-col">
                      类别
                    </th>
                    <th scope="col">基期均值（{yearSpanLabel(data.pre_years)}）</th>
                    <th scope="col">后期均值（{yearSpanLabel(data.post_years)}）</th>
                    <th scope="col">前后变化</th>
                    <th scope="col" className="text-col">
                      状态 / 排除原因
                    </th>
                    {onSelectIndustry && <th scope="col">操作</th>}
                  </tr>
                </thead>
                <tbody>
                  {data.industries.map((row) => (
                    <tr key={row.industry}>
                      <td>{sectorLabel(row.industry)}</td>
                      <td className="text-col">{row.group === "goods" ? "货物（A–C）" : "服务/非货物"}</td>
                      <td>{fmtObservedLevel(row.pre_mean, data.unit)}</td>
                      <td>{fmtObservedLevel(row.post_mean, data.unit)}</td>
                      <td>{fmtObservedChange(row.rank_value, data.delta_unit)}</td>
                      <td className="text-col">
                        {row.excluded_reason ?? (data.metric === "3b_VA_GVC_C_share" && row.has_negative_sva ? "有效（含负 SVA 年份）" : "有效")}
                      </td>
                      {onSelectIndustry && (
                        <td>
                          <button
                            type="button"
                            className="secondary"
                            style={{ padding: "2px 7px", fontSize: 11.5 }}
                            onClick={() => onSelectIndustry(row.industry)}
                          >
                            设为例子行业
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollableRegion>
          </details>
        </>
      )}
    </section>
  );
}

/* ------------------------------ Component 2: TeachingIndustryExposureChart */

export function TeachingIndustryExposureChart({
  data,
  limit = 15,
  onSelectIndustry,
}: TeachingIndustryExposureChartProps) {
  const { wrapRef, Tip, show, showFor, hide } = useHoverTip();
  const [measure, measured] = useMeasuredWidth<HTMLDivElement>();
  const [sectorFilter, setSectorFilter] = useState<SectorFilter>("all");
  const [expanded, setExpanded] = useState(false);
  const [activeCode, setActiveCode] = useState<string | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const nodeRefs = useRef<(SVGGElement | null)[]>([]);

  useEffect(() => {
    hide();
  }, [data, sectorFilter, expanded, hide]);

  const filtered = useMemo(() => {
    if (sectorFilter === "all") return data.industries;
    return data.industries.filter((row) => row.group === sectorFilter);
  }, [data.industries, sectorFilter]);

  const limited = !expanded && filtered.length > limit;
  const shown = limited ? filtered.slice(0, limit) : filtered;
  const lastYear = data.years.at(-1);

  const width = measured > 0 ? Math.round(Math.min(1060, Math.max(580, measured))) : 640;
  const labelW = 154;
  const valueRoom = 56;
  const rowH = 19;
  const barH = 11;
  const padT = 8;
  const axisH = 34;
  const barW = width - labelW - valueRoom;
  const height = padT + Math.max(shown.length, 1) * rowH + axisH;

  const maxPp = Math.max(...shown.map((row) => (row.mean_x_last ?? 0) * 100), 1);
  const { hi, ticks } = niceDomain(0, maxPp, 4);
  const scale = (pp: number) => (pp / (hi || 1)) * barW;

  const remembered = shown.findIndex((row) => row.industry === activeCode);
  const activeIndex = remembered >= 0 ? remembered : 0;

  const pointsText = (share: number | null) =>
    share === null ? "—" : share === 0 ? "0" : percentagePoints(share);

  const tipLines = (row: TeachingIndustryRow): TipLine[] => [
    ["", sectorLabel(row.industry)],
    ["行业类别", row.group === "goods" ? "货物行业（A–C，受加税）" : "非货物行业（D–S，免税，X = 0）"],
    [
      `${lastYear ?? "末年"} 年平均关税暴露 X`,
      `${pointsText(row.mean_x_last)} 个百分点`,
      row.group === "goods" ? GOODS_COLOR : UNTAXED,
    ],
    ["基期平均对美出口份额 w", row.mean_w !== null ? `${percentagePoints(row.mean_w)}%` : "—"],
    ["覆盖被加税国家数", `${row.n_countries} 国`],
    ...(onSelectIndustry ? [["交互", "点击或按回车设为上方例子行业"] as TipLine] : []),
  ];

  const onKeyDown = (event: KeyboardEvent, index: number, code: string) => {
    let next: number | undefined;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") next = Math.min(shown.length - 1, index + 1);
    else if (event.key === "ArrowUp" || event.key === "ArrowLeft") next = Math.max(0, index - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = shown.length - 1;
    else if ((event.key === "Enter" || event.key === " ") && onSelectIndustry) {
      event.preventDefault();
      onSelectIndustry(code);
      return;
    }
    if (next === undefined) return;
    event.preventDefault();
    setActiveCode(shown[next].industry);
    nodeRefs.current[next]?.focus();
  };

  return (
    <div ref={wrapRef} className="hover-wrap teaching-industry-exposure">
      <div className="ind-trends-tabs-row">
        <span className="ind-trends-badge simulated">{SIMULATED_BADGE_TEXT}</span>
        <div className="ind-trends-segmented" role="group" aria-label="按行业类别筛选模拟暴露">
          {(
            [
              ["all", `全部（${data.sample.industries}）`],
              ["goods", `货物 A–C（${data.sample.goods_industries}）`],
              ["services", `非货物 D–S（${data.sample.services_industries}，X=0）`],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={sectorFilter === key}
              onClick={() => {
                setSectorFilter(key);
                setExpanded(false);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="ind-trends-legend" aria-hidden="true">
        <span>
          <i style={{ background: GOODS_COLOR }} />
          货物行业（A–C，被加税 25%）
        </span>
        <span>
          <i style={{ background: UNTAXED }} />
          非货物行业（D–S，不加税，X = 0）
        </span>
      </div>

      {shown.length > 0 && (
        <div ref={measure}>
          <svg
            viewBox={`0 0 ${width} ${height}`}
            role="group"
            aria-label={`教学模拟 ${data.sample.taxed_countries} 个被加税国家的 ${shown.length} 个行业 ${lastYear ?? ""} 年平均关税暴露 X（个百分点）`}
            style={{ display: "block", width: "100%", maxWidth: width, height: "auto" }}
          >
            <g aria-hidden="true">
              {ticks.map((tick) => {
                const tx = labelW + scale(tick);
                return (
                  <g key={tick}>
                    <line
                      x1={tx}
                      x2={tx}
                      y1={padT}
                      y2={padT + shown.length * rowH}
                      stroke={tick === 0 ? ZERO_LINE : "#eceef3"}
                      strokeWidth={1}
                    />
                    <text x={tx} y={padT + shown.length * rowH + 14} textAnchor="middle" fontSize={10} fill="#5f6677">
                      {tick}
                    </text>
                  </g>
                );
              })}
              <text x={labelW + barW / 2} y={height - 4} textAnchor="middle" fontSize={10.5} fill="#5f6677">
                {`${lastYear ?? ""} 年 ${data.sample.taxed_countries} 个被加税国家平均 X（个百分点）`}
              </text>
            </g>
            {shown.map((row, index) => {
              const yTop = padT + index * rowH;
              const pp = (row.mean_x_last ?? 0) * 100;
              const fill = row.group === "goods" && pp > 0 ? GOODS_COLOR : UNTAXED;
              return (
                <g
                  key={row.industry}
                  data-industry={row.industry}
                  data-group={row.group}
                  ref={(node) => {
                    nodeRefs.current[index] = node;
                  }}
                  role="graphics-symbol"
                  className="ind-trends-bar-row"
                  tabIndex={index === activeIndex ? 0 : -1}
                  aria-label={`${sectorLabel(row.industry)}：${row.group === "goods" ? "货物行业" : "非货物行业不加税"}，平均 X = ${pointsText(row.mean_x_last)} 个百分点${onSelectIndustry ? "，按回车设为上方例子行业" : ""}`}
                  onClick={() => onSelectIndustry?.(row.industry)}
                  onMouseMove={(event) => show(event, tipLines(row))}
                  onMouseLeave={hide}
                  onKeyDown={(event) => onKeyDown(event, index, row.industry)}
                  onFocus={(event) => {
                    setActiveCode(row.industry);
                    setFocused(index);
                    showFor(event.currentTarget, tipLines(row));
                  }}
                  onBlur={() => {
                    setFocused(null);
                    hide();
                  }}
                >
                  <rect
                    x={0}
                    y={yTop}
                    width={width}
                    height={rowH}
                    rx={4}
                    fill="transparent"
                    stroke={focused === index ? "#3f3cd6" : "none"}
                    strokeWidth={1.5}
                  />
                  <text x={labelW - 6} y={yTop + rowH / 2 + 3.8} textAnchor="end" fontSize={11} fontWeight={500} fill="#2c3240">
                    {shortSector(row.industry, 12)}
                  </text>
                  <rect
                    x={labelW}
                    y={yTop + (rowH - barH) / 2}
                    width={pp > 0 ? Math.max(scale(pp), 2) : 1.5}
                    height={barH}
                    rx={2}
                    fill={fill}
                  />
                  <text
                    x={labelW + (pp > 0 ? scale(pp) : 2) + 5}
                    y={yTop + rowH / 2 + 3.6}
                    fontSize={10.5}
                    fill="#2c3240"
                    style={{ fontVariantNumeric: "tabular-nums" }}
                  >
                    {pointsText(row.mean_x_last)}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      )}

      {filtered.length > limit && (
        <div className="ind-trends-actions">
          <button type="button" className="secondary" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
            {expanded ? `只看 X 最高的 ${limit} 个行业` : `展开全部 ${filtered.length} 个行业`}
          </button>
        </div>
      )}

      <p className="ind-trends-note">
        {data.excluded_note}
        {onSelectIndustry ? " 点击或按回车可将行业填入上方“举个例子”。" : ""}
      </p>

      <details className="ind-trends-table-details">
        <summary>查看 {data.industries.length} 个行业模拟暴露 X 读数表</summary>
        <ScrollableRegion className="table-wrap bounded-data-table" label="模拟行业关税暴露 X 读数表">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">行业</th>
                <th scope="col" className="text-col">
                  是否加税
                </th>
                <th scope="col">{lastYear ?? "末年"} 平均 X（个百分点）</th>
                <th scope="col">基期平均对美份额 w（%）</th>
                <th scope="col">被加税国数</th>
              </tr>
            </thead>
            <tbody>
              {data.industries.map((row) => (
                <tr key={row.industry}>
                  <td>{sectorLabel(row.industry)}</td>
                  <td className="text-col">{row.group === "goods" ? "货物（加税）" : "非货物（免税）"}</td>
                  <td>{pointsText(row.mean_x_last)}</td>
                  <td>{row.mean_w !== null ? `${percentagePoints(row.mean_w)}%` : "—"}</td>
                  <td>{row.n_countries}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableRegion>
      </details>
      {Tip}
    </div>
  );
}

/* -------------------------------- Component 3: TeachingIndustryTrendsPanel */

export function TeachingIndustryTrendsPanel({
  outcome,
  fetchTeachingIndustries,
  exampleCountry,
  levelScale,
  unit,
  onGoStepTen,
}: TeachingIndustryTrendsPanelProps) {
  const lesson = REGRESSION_LESSONS[outcome];
  const displayMeta = teachingUnitFor(outcome, unit);
  const scale = levelScale ?? displayMeta.scale;
  const displayUnit = unit ?? displayMeta.unit;
  const digits = displayMeta.digits;

  const isImposerOrInvalid = !exampleCountry || exampleCountry === "USA" || exampleCountry === "ROW";
  const [scopeMode, setScopeMode] = useState<"taxed" | "example">("taxed");
  const [sectorFilter, setSectorFilter] = useState<SectorFilter>("all");
  const [sortBy, setSortBy] = useState<"exposure" | "delta">("exposure");
  const [expanded, setExpanded] = useState(false);

  // If exampleCountry changes to USA/empty while in example mode, fall back safely.
  useEffect(() => {
    if (scopeMode === "example" && isImposerOrInvalid) {
      setScopeMode("taxed");
    }
  }, [scopeMode, isImposerOrInvalid]);

  const queryCountry = scopeMode === "example" && !isImposerOrInvalid ? exampleCountry! : "";
  const requestKey = `teaching-industries:${queryCountry || "all"}`;
  const query = useAsync<TeachingIndustriesResponse>(
    (signal) => fetchTeachingIndustries(queryCountry || undefined, signal),
    [requestKey],
    { requestKey },
  );
  const data = query.status === "success" ? query.data : null;

  const { wrapRef, Tip, show, showFor, hide } = useHoverTip();
  const [measure, measured] = useMeasuredWidth<HTMLDivElement>();
  const [activeCode, setActiveCode] = useState<string | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const nodeRefs = useRef<(SVGGElement | null)[]>([]);

  useEffect(() => {
    hide();
  }, [data, outcome, sectorFilter, sortBy, expanded, hide]);

  const lines: GroupLine[] = useMemo(() => {
    if (!data) return [];
    const byGroup = data.sector_group_trends[outcome] ?? {};
    const toPoints = (raw: TeachingIndustryChangePoint[] | undefined) =>
      (raw ?? []).filter((pt): pt is { year: number; change: number } => pt.change !== null && Number.isFinite(pt.change));

    if (data.industry_scope === "country") {
      return [
        { key: "country_goods", label: "货物（A–C）", color: GOODS_COLOR, points: toPoints(byGroup.country_goods) },
        {
          key: "country_services",
          label: "非货物（X=0）",
          color: SERVICES_COLOR,
          dashed: true,
          points: toPoints(byGroup.country_services),
        },
      ].filter((line) => line.points.length > 0);
    }

    return [
      { key: "wave1_goods", label: "第一批·货物（加税）", color: TAXED, points: toPoints(byGroup.wave1_goods) },
      { key: "wave1_services", label: "第一批·非货物（X=0）", color: TAXED, dashed: true, points: toPoints(byGroup.wave1_services) },
      { key: "wave2_goods", label: "第二批·货物（加税）", color: TAXED_LATER, points: toPoints(byGroup.wave2_goods) },
      { key: "untaxed_goods", label: "未被加税国家（X=0）", color: UNTAXED, points: toPoints(byGroup.untaxed_goods) },
    ].filter((line) => line.points.length > 0);
  }, [data, outcome]);

  const markers = useMemo(() => {
    if (!data) return [];
    if (data.industry_scope === "country") {
      return data.country_start_year != null
        ? [{ year: data.country_start_year, label: `${data.country_start_year} 年加税` }]
        : [];
    }
    const waveNames = ["第一批", "第二批"];
    return data.policy_years.map((yr, idx) => ({
      year: yr,
      label: `${yr} 年${waveNames[idx] ?? `第 ${idx + 1} 批`}加税`,
    }));
  }, [data]);

  const rankedIndustries = useMemo(() => {
    if (!data) return [];
    const base = (sectorFilter === "all" ? data.industries : data.industries.filter((row) => row.group === sectorFilter))
      .filter((row) => {
        const d = row.outcomes[outcome]?.delta_last;
        return d !== null && d !== undefined && Number.isFinite(d);
      });
    const copy = [...base];
    if (sortBy === "delta") {
      copy.sort((a, b) => {
        const av = Math.abs(a.outcomes[outcome]!.delta_last!);
        const bv = Math.abs(b.outcomes[outcome]!.delta_last!);
        return bv - av || a.industry.localeCompare(b.industry);
      });
    }
    return copy;
  }, [data, outcome, sectorFilter, sortBy]);

  const limit = 12;
  const limited = !expanded && rankedIndustries.length > limit;
  const shown = limited ? rankedIndustries.slice(0, limit) : rankedIndustries;

  const lastYear = data?.years.at(-1);
  const summaryStats = data?.summary[outcome];
  const isCountryUntaxed = data?.industry_scope === "country" && data.country_taxed === false;

  const width = measured > 0 ? Math.round(Math.min(1060, Math.max(580, measured))) : 640;
  const labelW = 148;
  const valueRoom = 108;
  const rowH = 22;
  const barH = 12;
  const padT = 8;
  const axisH = 34;
  const plotW = width - labelW - valueRoom;
  const zeroX = labelW + plotW / 2;
  const halfW = plotW / 2;
  const scaledDeltas = shown.map((row) => row.outcomes[outcome]!.delta_last! * scale);
  const { extent, ticks } = symmetricAxis(scaledDeltas.length ? scaledDeltas : [1]);
  const xPos = (val: number) => zeroX + (val / extent) * halfW;
  const height = padT + Math.max(shown.length, 1) * rowH + axisH;

  const remembered = shown.findIndex((row) => row.industry === activeCode);
  const activeIndex = remembered >= 0 ? remembered : 0;

  const rowTipLines = (row: TeachingIndustryRow): TipLine[] => {
    const stat = row.outcomes[outcome];
    const xPp = row.mean_x_last === null ? "—" : row.mean_x_last === 0 ? "0" : percentagePoints(row.mean_x_last);
    const postSpan = data && data.post_years.length > 0 ? `（${yearSpanLabel(data.post_years)}）` : "";
    return [
      ["", `${sectorLabel(row.industry)}（${row.group === "goods" ? "货物 A–C" : "非货物免税 D–S"}）`],
      [`${lastYear ?? "末年"} 年关税暴露 X`, `${xPp} 个百分点`],
      [
        `${lastYear ?? "末年"} 年相对基期变化`,
        fmtTeachingDelta(stat?.delta_last ?? null, scale, displayUnit, digits),
        row.group === "goods" ? GOODS_COLOR : SERVICES_COLOR,
      ],
      [
        isCountryUntaxed ? "加税后平均变化（未加税）" : `加税后平均变化${postSpan}`,
        isCountryUntaxed ? "—" : fmtTeachingDelta(stat?.delta_post ?? null, scale, displayUnit, digits),
      ],
    ];
  };

  const onBarKeyDown = (event: KeyboardEvent, index: number) => {
    let next: number | undefined;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") next = Math.min(shown.length - 1, index + 1);
    else if (event.key === "ArrowUp" || event.key === "ArrowLeft") next = Math.max(0, index - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = shown.length - 1;
    if (next === undefined) return;
    event.preventDefault();
    setActiveCode(shown[next].industry);
    nodeRefs.current[next]?.focus();
  };

  return (
    <div className="teaching-industry-trends-panel">
      <div className="ind-trends-head">
        <span className="ind-trends-badge simulated">{SIMULATED_BADGE_TEXT}</span>
      </div>
      <p className="muted teaching-data-note" role="note">
        {GENERATED_DATA_NOTE}
      </p>

      <div className="ind-trends-crosslink" role="note">
        <span>此处展示本步回归所用的课程模拟 Y（v13）在各行业的变动；查看真实 OECD ICIO（2016–2020）各行业历史走势，请见步骤 10「真实世界对照」。</span>
        {onGoStepTen && (
          <button type="button" className="secondary" style={{ padding: "2px 8px", fontSize: 12 }} onClick={onGoStepTen}>
            前往步骤 10 真实对照
          </button>
        )}
      </div>

      <div className="ind-trends-tabs-row">
        <div className="ind-trends-segmented" role="group" aria-label="模拟行业趋势样本范围">
          <button
            type="button"
            aria-pressed={scopeMode === "taxed"}
            onClick={() => setScopeMode("taxed")}
          >
            {data ? `${data.sample.taxed_countries} 个被加税国家汇总` : "被加税国家汇总"}
          </button>
          <button
            type="button"
            aria-pressed={scopeMode === "example"}
            disabled={isImposerOrInvalid}
            onClick={() => setScopeMode("example")}
          >
            {exampleCountry && !isImposerOrInvalid
              ? `步骤 10 例子国（${countryLabel(exampleCountry)}）`
              : "步骤 10 例子国（不可用）"}
          </button>
        </div>
        {exampleCountry === "USA" && (
          <span className="muted" style={{ fontSize: 12 }} role="note">
            美国是加征关税的一方，不在教学回归样本中，当前展示被加税国家汇总。
          </span>
        )}
      </div>

      {query.status === "loading" && (
        <div className="reg-request-state" role="status" aria-busy="true">
          正在读取模拟面板的各行业变化趋势…
        </div>
      )}

      {query.status === "error" && (
        <div className="error-box" role="alert">
          {userFacingRequestError(query.error, "模拟行业变化趋势读取失败")}{" "}
          <button type="button" className="secondary" onClick={query.retry}>
            重试
          </button>
        </div>
      )}

      {data && (
        <div className="ind-trends-teaching-stack">
          <div className="ind-trends-subcard">
            <GroupChangeChart
              years={data.years}
              baselineYears={data.pre_years}
              markers={markers}
              lines={lines}
              scale={scale}
              unit={displayUnit}
              title={
                data.industry_scope === "country"
                  ? `${data.country ? countryLabel(data.country) : ""}：${isCountryUntaxed ? "货物（未被加税）与非货物（X=0）" : "货物（受加税）与非货物（X=0）"}${lesson.shortMetric}均值变化`
                  : `分行业类别：货物（加税）与非货物（免税 X=0）${lesson.shortMetric}均值变化`
              }
            />
            {summaryStats && (
              <p className="ind-trends-note" role="note">
                {isCountryUntaxed
                  ? `${lastYear ?? "末年"} 年相对基期（${yearSpanLabel(data.pre_years)}）：货物行业平均变化 ${fmtTeachingDelta(summaryStats.goods_delta_last, scale, displayUnit, digits)}，非货物行业变化 ${fmtTeachingDelta(summaryStats.services_delta_last, scale, displayUnit, digits)}，货物相对非货物差值 ${fmtTeachingDelta(summaryStats.goods_minus_services_last, scale, displayUnit, digits)}（该经济体未被加税，加税后均值 ΔY 为 —；其变动来自模拟宏观混杂与共同年份趋势）。`
                  : `${lastYear ?? "末年"} 年相对基期（${yearSpanLabel(data.pre_years)}）：货物行业平均变化 ${fmtTeachingDelta(summaryStats.goods_delta_last, scale, displayUnit, digits)}，免税非货物行业变化 ${fmtTeachingDelta(summaryStats.services_delta_last, scale, displayUnit, digits)}，货物相对非货物额外变化 ${fmtTeachingDelta(summaryStats.goods_minus_services_last, scale, displayUnit, digits)}${summaryStats.goods_minus_services_post != null ? `（加税后${data.post_years.length ? ` ${yearSpanLabel(data.post_years)}` : ""}均值额外变化 ${fmtTeachingDelta(summaryStats.goods_minus_services_post, scale, displayUnit, digits)}）` : ""}。非货物行业 X 始终为 0 仍发生同向变动，说明宏观混杂与共同年份趋势必须靠控制变量和固定效应剥离。`}
              </p>
            )}
          </div>

          <div className="ind-trends-subcard" ref={wrapRef}>
            <div className="ind-trends-subcard-head">
              <h4 className="ind-trends-subcard-title">
                {`${data.sample.industries} 个行业 ${lastYear ?? "末年"} 年相对基期变化（ΔY，单位：${displayUnit}）`}
              </h4>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                <div className="ind-trends-segmented" role="group" aria-label="按行业类别筛选模拟ΔY">
                  {(
                    [
                      ["all", "全部"],
                      ["goods", "货物 A–C"],
                      ["services", "非货物 D–S"],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      aria-pressed={sectorFilter === key}
                      onClick={() => {
                        setSectorFilter(key);
                        setExpanded(false);
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="ind-trends-segmented" role="group" aria-label="行业排行排序方式">
                  <button type="button" aria-pressed={sortBy === "exposure"} onClick={() => setSortBy("exposure")}>
                    按暴露 X 排序
                  </button>
                  <button type="button" aria-pressed={sortBy === "delta"} onClick={() => setSortBy("delta")}>
                    按 |ΔY| 排序
                  </button>
                </div>
              </div>
            </div>

            <div className="ind-trends-legend" aria-hidden="true">
              <span>
                <i style={{ background: GOODS_COLOR }} />
                {isCountryUntaxed ? "货物（A–C，未被加税，X=0）" : "货物（A–C，加税 25%）"}
              </span>
              <span>
                <i style={{ background: SERVICES_COLOR }} />
                非货物（D–S，X = 0）
              </span>
              <span>右侧括号内为末年平均关税暴露 X（个百分点）</span>
            </div>

            <div ref={measure}>
              {shown.length === 0 ? (
                <p className="muted" role="status">当前筛选条件下没有可计算末年相对基期变化的行业。</p>
              ) : (
              <svg
                viewBox={`0 0 ${width} ${height}`}
                role="group"
                aria-label={`模拟面板 ${shown.length} 个行业 ${lesson.shortMetric} ${lastYear ?? ""} 年相对基期变化`}
                style={{ display: "block", width: "100%", maxWidth: width, height: "auto" }}
              >
                <g aria-hidden="true">
                  {ticks.map((tick) => {
                    const tx = xPos(tick);
                    return (
                      <g key={tick}>
                        <line
                          x1={tx}
                          x2={tx}
                          y1={padT}
                          y2={padT + shown.length * rowH}
                          stroke={tick === 0 ? ZERO_LINE : "#eceef4"}
                          strokeWidth={tick === 0 ? 1.2 : 1}
                        />
                        <text x={tx} y={padT + shown.length * rowH + 14} textAnchor="middle" fontSize={10} fill="#5f6677">
                          {tick === 0 ? "0" : fmtSigned(tick, digits)}
                        </text>
                      </g>
                    );
                  })}
                  <text x={labelW + plotW / 2} y={height - 4} textAnchor="middle" fontSize={10.5} fill="#5f6677">
                    {`${lastYear ?? "末年"} 年相对 ${yearSpanLabel(data.pre_years)} 均值变化（${displayUnit}）`}
                  </text>
                </g>
                {shown.map((row, index) => {
                  const delta = row.outcomes[outcome]!.delta_last!;
                  const scaled = delta * scale;
                  const yTop = padT + index * rowH;
                  const xEnd = xPos(scaled);
                  const barX = Math.min(zeroX, xEnd);
                  const barW = Math.max(Math.abs(xEnd - zeroX), 1.5);
                  const color = row.group === "goods" ? GOODS_COLOR : SERVICES_COLOR;
                  const xText =
                    row.mean_x_last === null ? "—" : row.mean_x_last === 0 ? "0" : percentagePoints(row.mean_x_last);
                  return (
                    <g
                      key={row.industry}
                      data-industry={row.industry}
                      data-group={row.group}
                      ref={(node) => {
                        nodeRefs.current[index] = node;
                      }}
                      role="graphics-symbol"
                      className="ind-trends-bar-row"
                      tabIndex={index === activeIndex ? 0 : -1}
                      aria-label={`${sectorLabel(row.industry)}：${fmtTeachingDelta(delta, scale, displayUnit, digits)}，平均 X = ${xText} 个百分点`}
                      onMouseMove={(event) => show(event, rowTipLines(row))}
                      onMouseLeave={hide}
                      onKeyDown={(event) => onBarKeyDown(event, index)}
                      onFocus={(event) => {
                        setActiveCode(row.industry);
                        setFocused(index);
                        showFor(event.currentTarget, rowTipLines(row));
                      }}
                      onBlur={() => {
                        setFocused(null);
                        hide();
                      }}
                    >
                      <rect
                        x={0}
                        y={yTop}
                        width={width}
                        height={rowH}
                        rx={4}
                        fill="transparent"
                        stroke={focused === index ? "#3f3cd6" : "none"}
                        strokeWidth={1.5}
                      />
                      <text x={labelW - 6} y={yTop + rowH / 2 + 3.8} textAnchor="end" fontSize={11} fontWeight={500} fill="#2c3240">
                        {shortSector(row.industry, 12)}
                      </text>
                      <rect x={barX} y={yTop + (rowH - barH) / 2} width={barW} height={barH} rx={2} fill={color} />
                      <text
                        x={width - valueRoom + 4}
                        y={yTop + rowH / 2 + 3.6}
                        fontSize={10}
                        fill="#2c3240"
                        style={{ fontVariantNumeric: "tabular-nums" }}
                      >
                        {`${fmtSigned(scaled, digits)} (X ${xText})`}
                      </text>
                    </g>
                  );
                })}
              </svg>
              )}
            </div>

            {rankedIndustries.length > limit && (
              <div className="ind-trends-actions">
                <button type="button" className="secondary" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
                  {expanded ? `只看前 ${limit} 个行业` : `展开全部 ${rankedIndustries.length} 个行业`}
                </button>
              </div>
            )}

            <p className="ind-trends-note">{data.excluded_note}</p>

            <details className="ind-trends-table-details">
              <summary>查看全部 {data.industries.length} 个行业模拟 ΔY 读数表</summary>
              <ScrollableRegion className="table-wrap bounded-data-table" label="模拟面板行业变化读数表">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">行业</th>
                      <th scope="col" className="text-col">
                        类别
                      </th>
                      <th scope="col">平均 X（个百分点）</th>
                      <th scope="col">{`${lastYear ?? "末年"} ΔY（${displayUnit}）`}</th>
                      <th scope="col">{isCountryUntaxed ? "加税后均值 ΔY（未加税）" : `加税后${data.post_years.length ? `（${yearSpanLabel(data.post_years)}）` : ""}均值 ΔY（${displayUnit}）`}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.industries.map((row) => {
                      const stat = row.outcomes[outcome];
                      return (
                        <tr key={row.industry}>
                          <td>{sectorLabel(row.industry)}</td>
                          <td className="text-col">{row.group === "goods" ? "货物（A–C）" : "非货物（X=0）"}</td>
                          <td>
                            {row.mean_x_last === null ? "—" : row.mean_x_last === 0 ? "0" : percentagePoints(row.mean_x_last)}
                          </td>
                          <td>{fmtTeachingDelta(stat?.delta_last ?? null, scale, displayUnit, digits)}</td>
                          <td>{isCountryUntaxed ? "—" : fmtTeachingDelta(stat?.delta_post ?? null, scale, displayUnit, digits)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </ScrollableRegion>
            </details>
            {Tip}
          </div>
        </div>
      )}
    </div>
  );
}
