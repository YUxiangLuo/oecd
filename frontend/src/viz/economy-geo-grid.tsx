/**
 * Border-safe 76-economy geographic tile grid (`EconomyGeoGrid`).
 *
 * Shared visualization primitive for:
 *  - Steps 6–8 国家对比 ("地理分布" toggle): sequential or diverging-around-1.0 metric coloring + click-to-compare
 *  - Step 10 冲击与分组 (Wave 2): categorical tariff wave (Wave 1 / Wave 2 / Untaxed / Imposer) + intensity coloring
 *
 * Strictly border-safe: renders uniform equal-area schematic tiles (no national borders,
 * coastlines, or administrative boundaries), uses audited `COUNTRY_NAMES`, excludes ROW
 * with an explicit footnote, meets WCAG AA >= 4.5:1 tile text contrast, and supports full
 * 2D arrow-key roving tabindex navigation including partial datasets (e.g., 14-economy CI).
 */
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useHoverTip, type TipLine } from "./hover";
import { CAT, COUNTRY_NAMES, countryLabel } from "./shared";
import {
  GEO_GRID_COLS,
  GEO_GRID_DEFAULT_CAPTION,
  GEO_GRID_DEFAULT_FOOTNOTE,
  GEO_GRID_REGION_LABELS,
  GEO_GRID_ROWS,
  GEO_GRID_TILES,
  nextGeoGridCode,
  orderedAvailableTiles,
} from "./geo-grid-layout";
import "./economy-geo-grid.css";

export type EconomyGeoGridMode = "sequential" | "diverging" | "wave";

export interface EconomyGeoTileDatum {
  /** Primary numeric value for color intensity scaling. Null means value unavailable. */
  value: number | null;
  /** Pre-formatted display string for tooltip and live readout bar. */
  formatted?: string;
  /** Tariff wave category when `mode="wave"`: 0 = untaxed, 1 = wave 1 (2018), 2 = wave 2 (2019). */
  wave?: 0 | 1 | 2;
  /** Marks the policy-imposing economy (e.g., USA in Step 10). */
  imposer?: boolean;
  /** Short status badge for tooltip/readout (e.g., "第 3/76 位" or "2018 首批加税"). */
  statusLabel?: string;
  /** Optional custom tooltip lines replacing the default tooltip body. */
  tipLines?: TipLine[];
  /** Extra description appended to the tile's accessible name. */
  ariaDetail?: string;
  /** Explicitly disable click/keyboard selection while still rendering the tile. */
  disabled?: boolean;
}

export interface EconomyGeoGridLegend {
  lowLabel?: string;
  midLabel?: string;
  highLabel?: string;
  wave1Label?: string;
  wave2Label?: string;
  untaxedLabel?: string;
  imposerLabel?: string;
}

export interface EconomyGeoGridProps {
  /** Heading and accessible name for the schematic grid. */
  title: string;
  /** Optional one-line reading hint below the title. */
  subtitle?: string;
  /** Metric label shown in default tooltips and the live readout bar. */
  metricLabel: string;
  /** Color encoding mode: sequential ramp, diverging around `pivot`, or categorical+intensity waves. */
  mode: EconomyGeoGridMode;
  /** Center value for `mode="diverging"` (default: `1.0`). */
  pivot?: number;
  /** Map from ISO3 economy code to tile data. Omitted economies render muted/disabled. */
  items: Readonly<Record<string, EconomyGeoTileDatum>>;
  /** Selected/compared economy codes in display order. */
  selected?: readonly string[];
  /** Explicit highlight ring color per selected economy code (defaults to `CAT[index]`). */
  selectedColors?: Readonly<Record<string, string>>;
  /** Invoked when the student clicks or activates (Enter/Space) an available economy tile. */
  onSelect?: (country: string) => void;
  /** Optional legend text overrides. */
  legend?: EconomyGeoGridLegend;
  /** Schematic non-border caption (defaults to OECD ICIO 76-economy caption). */
  caption?: string;
  /** Disclosure footnote (defaults to ROW exclusion note). */
  footnote?: string;
  /** Optional fixed numeric domain `[min, max]` for intensity scaling. */
  scaleDomain?: readonly [number, number];
  /** Optional fallback formatter when `datum.formatted` is omitted. */
  formatValue?: (value: number) => string;
}

/** 6-step CVD-safe blue ramp; every stop guarantees >= 4.9:1 contrast with dark or white ink. */
export const GEO_SEQ_PALETTE = [
  "#e3effd",
  "#b9d5f9",
  "#7eb0ef",
  "#2b6fc9",
  "#1a4f96",
  "#0e3569",
] as const;

/** 7-step CVD-safe blue ↔ neutral ↔ burnt-amber ramp for diverging metrics (e.g., GVCPs around 1.0). */
export const GEO_DIV_PALETTE = [
  "#184f95",
  "#2f6db5",
  "#b8d4f4",
  "#eef1f6",
  "#fbe1c2",
  "#f0b36a",
  "#b85314",
] as const;

/** Wave 1 (2018) warm-orange intensity ramp (low → high exposure X). */
const WAVE1_RAMP = ["#f8cba0", "#ed9c4a", "#b3520e"] as const;
/** Wave 2 (2019) ochre-brown intensity ramp (paired with dashed border for CVD redundancy). */
const WAVE2_RAMP = ["#ebd5be", "#cfa37a", "#7a4010"] as const;
const UNTAXED_FILL = "#e8ecf2";
const IMPOSER_FILL = "#2c2a86";
const MISSING_FILL = "#f5f6fa";
const UNAVAILABLE_FILL = "#edf0f5";

const DARK_INK = "#11151f";
const LIGHT_INK = "#ffffff";
const MUTED_INK = "#6e7688";

/** Relative luminance of a #RRGGBB hex color (WCAG 2.1). */
export function hexLuminance(hex: string): number {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio between two #RRGGBB hex colors. */
export function hexContrastRatio(a: string, b: string): number {
  const la = hexLuminance(a);
  const lb = hexLuminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** Pick dark or light ink maximizing contrast against the tile background. */
export function inkForTileFill(fill: string): "#11151f" | "#ffffff" {
  return hexContrastRatio(LIGHT_INK, fill) >= hexContrastRatio(DARK_INK, fill)
    ? LIGHT_INK
    : DARK_INK;
}

interface TileVisualStyle {
  fill: string;
  ink: string;
  border: string;
  dashed: boolean;
  available: boolean;
  missing: boolean;
}

const TILE_W = 36;
const TILE_H = 30;
const TILE_GAP = 3;
const STEP_X = TILE_W + TILE_GAP;
const STEP_Y = TILE_H + TILE_GAP;
const PAD_X = 8;
const PAD_TOP = 24;
const PAD_BOTTOM = 10;
const SVG_W = PAD_X * 2 + GEO_GRID_COLS * STEP_X - TILE_GAP;
const SVG_H = PAD_TOP + GEO_GRID_ROWS * STEP_Y - TILE_GAP + PAD_BOTTOM;

const finite = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value);

function defaultFormat(value: number): string {
  return Math.abs(value) >= 100
    ? value.toLocaleString("zh-CN", { maximumFractionDigits: 1 })
    : value.toLocaleString("zh-CN", { maximumFractionDigits: 3 });
}

function clamp01(t: number): number {
  return Math.max(0, Math.min(1, t));
}

function resolveTileStyle(
  datum: EconomyGeoTileDatum | undefined,
  mode: EconomyGeoGridMode,
  pivot: number,
  domain: readonly [number, number],
  divMaxSpan: number,
  waveMax: number,
): TileVisualStyle {
  if (!datum) {
    return {
      fill: MISSING_FILL,
      ink: MUTED_INK,
      border: "#dce0ea",
      dashed: true,
      available: false,
      missing: true,
    };
  }

  if (mode === "wave") {
    if (datum.imposer) {
      return {
        fill: IMPOSER_FILL,
        ink: inkForTileFill(IMPOSER_FILL),
        border: "#1d1b63",
        dashed: false,
        available: !datum.disabled,
        missing: false,
      };
    }
    if (datum.wave === 1 || datum.wave === 2) {
      const ramp = datum.wave === 1 ? WAVE1_RAMP : WAVE2_RAMP;
      const t = finite(datum.value) && waveMax > 0 ? clamp01(Math.max(0, datum.value) / waveMax) : 0;
      const idx = t >= 0.65 ? 2 : t >= 0.25 ? 1 : 0;
      const fill = ramp[idx];
      return {
        fill,
        ink: inkForTileFill(fill),
        border: datum.wave === 1 ? "#a64c0d" : "#6b370c",
        dashed: datum.wave === 2,
        available: !datum.disabled,
        missing: false,
      };
    }
    return {
      fill: UNTAXED_FILL,
      ink: inkForTileFill(UNTAXED_FILL),
      border: "#8b94a6",
      dashed: false,
      available: !datum.disabled,
      missing: false,
    };
  }

  if (!finite(datum.value)) {
    return {
      fill: UNAVAILABLE_FILL,
      ink: DARK_INK,
      border: "#c5cbd8",
      dashed: true,
      available: !datum.disabled,
      missing: false,
    };
  }

  if (mode === "diverging") {
    const delta = datum.value - pivot;
    const span = divMaxSpan > 0 ? divMaxSpan : 1;
    const norm = Math.max(-1, Math.min(1, delta / span));
    let idx = 3;
    if (Math.abs(delta) <= span * 0.04) idx = 3;
    else if (norm <= -0.62) idx = 0;
    else if (norm <= -0.25) idx = 1;
    else if (norm < 0) idx = 2;
    else if (norm < 0.25) idx = 4;
    else if (norm < 0.62) idx = 5;
    else idx = 6;
    const fill = GEO_DIV_PALETTE[idx];
    return {
      fill,
      ink: inkForTileFill(fill),
      border: idx === 3 ? "#bfc6d4" : "rgba(17, 21, 31, 0.18)",
      dashed: false,
      available: !datum.disabled,
      missing: false,
    };
  }

  const [lo, hi] = domain;
  const t = hi > lo ? clamp01((datum.value - lo) / (hi - lo)) : 0.5;
  const idx = Math.min(GEO_SEQ_PALETTE.length - 1, Math.floor(t * GEO_SEQ_PALETTE.length));
  const fill = GEO_SEQ_PALETTE[idx];
  return {
    fill,
    ink: inkForTileFill(fill),
    border: "rgba(17, 21, 31, 0.16)",
    dashed: false,
    available: !datum.disabled,
    missing: false,
  };
}

export function EconomyGeoGrid({
  title,
  subtitle,
  metricLabel,
  mode,
  pivot = 1,
  items,
  selected = [],
  selectedColors,
  onSelect,
  legend,
  caption = GEO_GRID_DEFAULT_CAPTION,
  footnote = GEO_GRID_DEFAULT_FOOTNOTE,
  scaleDomain,
  formatValue = defaultFormat,
}: EconomyGeoGridProps) {
  const { wrapRef, Tip, show, showFor, hide } = useHoverTip();
  const tileRefs = useRef<Record<string, SVGGElement | null>>({});

  const availableCodes = useMemo(() => {
    const set = new Set<string>();
    for (const tile of GEO_GRID_TILES) {
      const datum = items[tile.code];
      if (datum && !datum.disabled) set.add(tile.code);
    }
    return set;
  }, [items]);

  const orderedAvailable = useMemo(
    () => orderedAvailableTiles(availableCodes),
    [availableCodes],
  );

  const presentCount = useMemo(
    () => GEO_GRID_TILES.filter((tile) => Boolean(items[tile.code])).length,
    [items],
  );
  const isPartialDataset = presentCount > 0 && presentCount < GEO_GRID_TILES.length;

  const [focusedCode, setFocusedCode] = useState<string | null>(null);
  const [hoveredCode, setHoveredCode] = useState<string | null>(null);

  const tabStopCode = useMemo(() => {
    if (focusedCode && availableCodes.has(focusedCode)) return focusedCode;
    const firstSelected = selected.find((code) => availableCodes.has(code));
    if (firstSelected) return firstSelected;
    return orderedAvailable[0]?.code ?? null;
  }, [focusedCode, availableCodes, selected, orderedAvailable]);

  const { domain, divMaxSpan, waveMax } = useMemo(() => {
    const numericValues = GEO_GRID_TILES
      .map((tile) => items[tile.code]?.value)
      .filter(finite);
    const computedMin = numericValues.length ? Math.min(...numericValues) : 0;
    const computedMax = numericValues.length ? Math.max(...numericValues) : 1;
    const dom: readonly [number, number] = scaleDomain ?? [computedMin, computedMax];
    const span = scaleDomain
      ? Math.max(Math.abs(scaleDomain[0] - pivot), Math.abs(scaleDomain[1] - pivot), 1e-6)
      : Math.max(...numericValues.map((value) => Math.abs(value - pivot)), 1e-6);
    const taxedValues = GEO_GRID_TILES
      .filter((tile) => {
        const d = items[tile.code];
        return d && (d.wave === 1 || d.wave === 2) && finite(d.value);
      })
      .map((tile) => Math.max(0, items[tile.code].value as number));
    const wMax = scaleDomain
      ? Math.max(scaleDomain[1], 1e-6)
      : Math.max(...taxedValues, 1e-6);
    return { domain: dom, divMaxSpan: span, waveMax: wMax };
  }, [items, pivot, scaleDomain]);

  const selectedIndexMap = useMemo(
    () => new Map(selected.map((code, index) => [code, index])),
    [selected],
  );

  const formatDatumValue = (datum: EconomyGeoTileDatum | undefined): string => {
    if (!datum) return "当前数据未包含";
    if (datum.formatted != null) return datum.formatted;
    if (finite(datum.value)) return formatValue(datum.value);
    return "不可用";
  };

  const defaultWaveStatus = (datum: EconomyGeoTileDatum): string | undefined => {
    if (datum.statusLabel) return datum.statusLabel;
    if (mode !== "wave") return undefined;
    if (datum.imposer) return legend?.imposerLabel ?? "加税发起国";
    if (datum.wave === 1) return legend?.wave1Label ?? "2018 首批加税";
    if (datum.wave === 2) return legend?.wave2Label ?? "2019 后续加税";
    return legend?.untaxedLabel ?? "未加税对照组";
  };

  const tipLinesFor = (code: string): TipLine[] => {
    const datum = items[code];
    if (datum?.tipLines?.length) return datum.tipLines;
    const lines: TipLine[] = [["", countryLabel(code)]];
    if (!datum) {
      lines.push(["状态", "当前数据集中未包含该经济体"]);
      return lines;
    }
    const status = defaultWaveStatus(datum);
    if (status) lines.push(["状态", status]);
    lines.push([metricLabel, formatDatumValue(datum)]);
    if (selectedIndexMap.has(code)) {
      const idx = selectedIndexMap.get(code)!;
      lines.push(["当前对比", idx === 0 ? "国家 A" : `对比国家 ${String.fromCharCode(65 + idx)}`]);
    } else if (onSelect && !datum.disabled) {
      lines.push(["操作", "点击加入或移出对比"]);
    }
    return lines;
  };

  const activeReadoutCode = hoveredCode ?? (focusedCode && items[focusedCode] ? focusedCode : null) ?? selected.find((code) => items[code]) ?? null;
  const activeDatum = activeReadoutCode ? items[activeReadoutCode] : undefined;

  const handleTileKeyDown = (event: KeyboardEvent<SVGGElement>, code: string) => {
    if (event.key === "Enter" || event.key === " ") {
      if (onSelect && availableCodes.has(code)) {
        event.preventDefault();
        onSelect(code);
      }
      return;
    }
    const next = nextGeoGridCode(availableCodes, code, event.key);
    if (!next) return;
    event.preventDefault();
    setFocusedCode(next);
    const target = tileRefs.current[next];
    if (target) {
      target.focus();
      showFor(target, tipLinesFor(next));
    }
  };

  const hasWave2 = useMemo(
    () => mode === "wave" && GEO_GRID_TILES.some((tile) => items[tile.code]?.wave === 2),
    [mode, items],
  );
  const hasImposer = useMemo(
    () => mode === "wave" && GEO_GRID_TILES.some((tile) => items[tile.code]?.imposer),
    [mode, items],
  );

  return (
    <section className="geo-grid-card" aria-label={title}>
      <div className="geo-grid-head">
        <h4 className="geo-grid-title">{title}</h4>
        <span className="geo-grid-caption">{caption}</span>
      </div>
      {subtitle && <p className="geo-grid-subtitle">{subtitle}</p>}

      <div className="geo-grid-legend" aria-label="图例">
        {mode === "wave" ? (
          <>
            <span className="geo-grid-legend-item">
              <i className="geo-grid-swatch" style={{ background: WAVE1_RAMP[1], borderColor: "#a64c0d" }} aria-hidden="true" />
              {legend?.wave1Label ?? "首批加税（深浅表示暴露度 X）"}
            </span>
            {hasWave2 && (
              <span className="geo-grid-legend-item">
                <i className="geo-grid-swatch geo-grid-swatch--dashed" style={{ background: WAVE2_RAMP[1], borderColor: "#6b370c" }} aria-hidden="true" />
                {legend?.wave2Label ?? "后续加税（虚线边框）"}
              </span>
            )}
            <span className="geo-grid-legend-item">
              <i className="geo-grid-swatch" style={{ background: UNTAXED_FILL, borderColor: "#8b94a6" }} aria-hidden="true" />
              {legend?.untaxedLabel ?? "未加税对照组"}
            </span>
            {hasImposer && (
              <span className="geo-grid-legend-item">
                <i className="geo-grid-swatch" style={{ background: IMPOSER_FILL, borderColor: "#1d1b63" }} aria-hidden="true" />
                {legend?.imposerLabel ?? "加税发起国"}
              </span>
            )}
          </>
        ) : mode === "diverging" ? (
          <>
            <span className="geo-grid-ramp">
              <span>{legend?.lowLabel ?? `< ${pivot}（偏下游）`}</span>
              <span className="geo-grid-ramp-bar" aria-hidden="true">
                {GEO_DIV_PALETTE.map((color) => <i key={color} style={{ background: color }} />)}
              </span>
              <span>{legend?.highLabel ?? `> ${pivot}（偏上游）`}</span>
            </span>
            <span className="geo-grid-legend-item">
              <i className="geo-grid-swatch" style={{ background: GEO_DIV_PALETTE[3], borderColor: "#bfc6d4" }} aria-hidden="true" />
              {legend?.midLabel ?? `接近 ${pivot}`}
            </span>
          </>
        ) : (
          <span className="geo-grid-ramp">
            <span>{legend?.lowLabel ?? `低（${formatValue(domain[0])}）`}</span>
            <span className="geo-grid-ramp-bar" aria-hidden="true">
              {GEO_SEQ_PALETTE.map((color) => <i key={color} style={{ background: color }} />)}
            </span>
            <span>{legend?.highLabel ?? `高（${formatValue(domain[1])}）`}</span>
          </span>
        )}
        {isPartialDataset && (
          <span className="geo-grid-legend-item">
            <i className="geo-grid-swatch geo-grid-swatch--dashed" style={{ background: MISSING_FILL, borderColor: "#dce0ea" }} aria-hidden="true" />
            当前数据未含（{GEO_GRID_TILES.length - presentCount}）
          </span>
        )}
      </div>

      <div
        ref={wrapRef}
        className="hover-wrap"
        onMouseLeave={() => {
          setHoveredCode(null);
          hide();
        }}
      >
        <svg
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          className="geo-grid-svg"
          role="group"
          aria-label={`${title}；${caption}；共展示 ${presentCount} 个可用经济体`}
        >
          {GEO_GRID_REGION_LABELS.map((item) => (
            <text
              key={item.region}
              x={PAD_X + item.col * STEP_X + TILE_W / 2}
              y={PAD_TOP + item.row * STEP_Y + 6}
              textAnchor={item.anchor}
              fontSize={10.5}
              fontWeight={600}
              fill="#5d6577"
              pointerEvents="none"
            >
              {item.label}
            </text>
          ))}

          {GEO_GRID_TILES.map((tile) => {
            const datum = items[tile.code];
            const style = resolveTileStyle(datum, mode, pivot, domain, divMaxSpan, waveMax);
            const x = PAD_X + tile.col * STEP_X;
            const y = PAD_TOP + tile.row * STEP_Y;
            const selIndex = selectedIndexMap.get(tile.code);
            const isSelected = selIndex !== undefined;
            const selColor = isSelected
              ? selectedColors?.[tile.code] ?? CAT[selIndex % CAT.length]
              : undefined;
            const interactive = style.available && Boolean(onSelect);
            const chineseName = COUNTRY_NAMES[tile.code] ?? tile.code;
            const valueText = formatDatumValue(datum);
            const status = datum ? defaultWaveStatus(datum) : undefined;
            const ariaLabel = [
              `${tile.code} ${chineseName}`,
              status,
              datum ? `${metricLabel} ${valueText}` : "当前数据未包含",
              isSelected ? "已选入对比" : null,
              datum?.ariaDetail,
            ].filter(Boolean).join("，");

            if (!style.available) {
              return (
                <g
                  key={tile.code}
                  className="geo-grid-tile"
                  data-code={tile.code}
                  data-missing={style.missing ? "true" : undefined}
                  aria-disabled="true"
                >
                  <title>{ariaLabel}</title>
                  <rect
                    x={x}
                    y={y}
                    width={TILE_W}
                    height={TILE_H}
                    rx={5}
                    fill={style.fill}
                    stroke={style.border}
                    strokeWidth={1}
                    strokeDasharray={style.dashed ? "3 2" : undefined}
                  />
                  <text
                    x={x + TILE_W / 2}
                    y={y + TILE_H / 2 + 4}
                    textAnchor="middle"
                    fontSize={10.5}
                    fontWeight={600}
                    fill={style.ink}
                    pointerEvents="none"
                  >
                    {tile.code}
                  </text>
                </g>
              );
            }

            return (
              <g
                key={tile.code}
                ref={(node) => { tileRefs.current[tile.code] = node; }}
                className="geo-grid-tile"
                data-code={tile.code}
                data-interactive={interactive ? "true" : undefined}
                data-selected={isSelected ? "true" : undefined}
                data-wave={mode === "wave" && datum?.wave !== undefined ? String(datum.wave) : undefined}
                role="button"
                tabIndex={tabStopCode === tile.code ? 0 : -1}
                aria-pressed={onSelect ? isSelected : undefined}
                aria-label={ariaLabel}
                onClick={() => {
                  setFocusedCode(tile.code);
                  onSelect?.(tile.code);
                }}
                onKeyDown={(event) => handleTileKeyDown(event, tile.code)}
                onMouseMove={(event) => {
                  setHoveredCode(tile.code);
                  show(event, tipLinesFor(tile.code));
                }}
                onFocus={(event) => {
                  setFocusedCode(tile.code);
                  showFor(event.currentTarget, tipLinesFor(tile.code));
                }}
                onBlur={() => {
                  hide();
                }}
              >
                <title>{ariaLabel}</title>
                <rect
                  className="geo-grid-tile-bg"
                  x={x}
                  y={y}
                  width={TILE_W}
                  height={TILE_H}
                  rx={5}
                  fill={style.fill}
                  stroke={isSelected ? selColor : style.border}
                  strokeWidth={isSelected ? 2.6 : style.dashed ? 1.5 : 1}
                  strokeDasharray={!isSelected && style.dashed ? "3 2" : undefined}
                />
                {isSelected && (
                  <rect
                    x={x - 1.5}
                    y={y - 1.5}
                    width={TILE_W + 3}
                    height={TILE_H + 3}
                    rx={6.5}
                    fill="none"
                    stroke="#ffffff"
                    strokeWidth={1.2}
                    pointerEvents="none"
                  />
                )}
                {isSelected && (
                  <rect
                    x={x - 2.5}
                    y={y - 2.5}
                    width={TILE_W + 5}
                    height={TILE_H + 5}
                    rx={7}
                    fill="none"
                    stroke={selColor}
                    strokeWidth={2}
                    pointerEvents="none"
                  />
                )}
                <rect
                  className="geo-grid-tile-focus"
                  x={x - 3}
                  y={y - 3}
                  width={TILE_W + 6}
                  height={TILE_H + 6}
                  rx={7.5}
                  fill="none"
                  opacity={0}
                  pointerEvents="none"
                />
                <text
                  x={x + TILE_W / 2}
                  y={y + TILE_H / 2 + 4}
                  textAnchor="middle"
                  fontSize={11}
                  fontWeight={700}
                  fill={style.ink}
                  pointerEvents="none"
                >
                  {tile.code}
                </text>
              </g>
            );
          })}
        </svg>
        {Tip}
      </div>

      <div className="geo-grid-readout" role="region" aria-label="当前经济体读数">
        {activeReadoutCode && activeDatum ? (
          <>
            <strong>{countryLabel(activeReadoutCode)}</strong>
            <span>{metricLabel}：</span>
            <span className="geo-grid-readout-val">{formatDatumValue(activeDatum)}</span>
            {defaultWaveStatus(activeDatum) && (
              <span className="geo-grid-readout-tag">{defaultWaveStatus(activeDatum)}</span>
            )}
            {selectedIndexMap.has(activeReadoutCode) && (
              <span className="geo-grid-readout-tag">
                {selectedIndexMap.get(activeReadoutCode) === 0
                  ? "当前国家 A"
                  : `对比国家 ${String.fromCharCode(65 + selectedIndexMap.get(activeReadoutCode)!)}`}
              </span>
            )}
          </>
        ) : (
          <span className="muted">
            悬停或使用方向键移动至任一经济体格，查看中文名称与精确数值{onSelect ? "；点击或按回车加入对比" : ""}。
          </span>
        )}
      </div>

      <p className="geo-grid-footnote">
        {footnote}
        {isPartialDataset ? ` 当前数据集包含 ${presentCount}/${GEO_GRID_TILES.length} 个具名经济体，其余以浅灰虚线占位。` : ""}
      </p>
    </section>
  );
}
