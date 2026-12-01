import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ScrollableRegion } from "../../a11y";
import { percentagePoints } from "../../format";
import type { TeachingCountriesResponse } from "../../types";
import { useMeasuredWidth } from "../../table-aids";
import { useHoverTip, type TipLine } from "../hover";
import { niceDomain } from "../nice-ticks";
import { countryLabel } from "../shared";
import { TAXED, TAXED_LATER, UNTAXED, ZERO_LINE } from "./palette";

type CountryRow = TeachingCountriesResponse["countries"][number];

/** X in percentage points as step 10 prints it; an exact zero reads "0". */
const points = (share: number) => (share === 0 ? "0" : percentagePoints(share));

/** "36/44 个行业被加税（8 个非货物行业不加税）", plus how many taxed goods industries export nothing to the US. */
export function countryIndustryNote(row: CountryRow): string {
  if (!row.taxed) return `0/${row.industries} 个行业被加税`;
  const goods = row.goods_industries;
  const notes = [
    ...(goods < row.industries ? [`${row.industries - goods} 个非货物行业不加税`] : []),
    ...(row.exposed_industries < goods ? [`${goods - row.exposed_industries} 个货物行业对美无出口：w = 0`] : []),
  ];
  return `${goods}/${row.industries} 个行业被加税${notes.length ? `（${notes.join("，")}）` : ""}`;
}

/** An amount in million USD (the ICIO unit) in 亿美元: no decimal from 100 up (248,900 → "2,489"), one decimal from 1
 * to 100 (300 → "3.0"), two significant digits below 1 (13 → "0.13"), and "0" for zero. */
export function yiUsd(millionUsd: number): string {
  const yi = millionUsd / 100;
  if (yi === 0) return "0 亿美元";
  const decimals = Math.abs(yi) >= 100 ? 0 : 1;
  const text = Math.abs(yi) >= 1
    ? yi.toLocaleString("zh-CN", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
    : String(Number(yi.toPrecision(2)));
  return `${text} 亿美元`;
}

/** A round threshold as set by the rule ("10 亿美元"), not as a reading. */
export function ruleYiUsd(millionUsd: number): string {
  const yi = millionUsd / 100;
  return Number.isInteger(yi) ? `${yi.toLocaleString("zh-CN")} 亿美元` : yiUsd(millionUsd);
}

/** "10–100 亿美元": both ends formatted alike, the unit once (a "12.34–100 亿美元" mix of two formats is avoided). */
export function ruleYiUsdRange(lowMillionUsd: number, highMillionUsd: number): string {
  const low = ruleYiUsd(lowMillionUsd), high = ruleYiUsd(highMillionUsd);
  const unit = " 亿美元";
  return low.endsWith(unit) && high.endsWith(unit) ? `${low.slice(0, -unit.length)}–${high}` : `${low}–${high}`;
}

type TaxedRule = Pick<TeachingCountriesResponse["taxed_rule"], "year" | "min_million_usd">;

/** A country's goods balance with the US in the rule's year, as ["2016 年对美货物顺差", "2,489 亿美元"] (or "逆差"). */
export function goodsBalance(row: Pick<CountryRow, "market_goods_surplus">, rule: Pick<TaxedRule, "year">): [string, string] {
  const surplus = row.market_goods_surplus;
  return [`${rule.year} 年对美货物${surplus < 0 ? "逆差" : "顺差"}`, yiUsd(Math.abs(surplus))];
}

/** "2016 年对美货物顺差 2,489 亿美元" (or "逆差 …"). */
export function goodsBalanceText(row: Pick<CountryRow, "market_goods_surplus">, rule: Pick<TaxedRule, "year">): string {
  return goodsBalance(row, rule).join(" ");
}

/** The data rule behind who is taxed, "2016 年对美货物贸易顺差 ≥ 10 亿美元". */
export function taxedRuleText(rule: TaxedRule, relation = " ≥ "): string {
  return `${rule.year} 年对美货物贸易顺差${relation}${ruleYiUsd(rule.min_million_usd)}`;
}

/** The industry count as short readout lines that fit the 260 px readout: "被加税行业 36 个（样本内共 44 个）" (the
 * total is the country's industries in the regression sample, which can be fewer than 45; only goods are taxed); for
 * a taxed country with goods industries that export nothing to the US, "其中 X > 0 35 个" and "其余 1 个 对美无出口：
 * w = 0" right under it; then "非货物行业 8 个，不加税". */
export function countryIndustryLines(row: CountryRow): TipLine[] {
  const goods = row.goods_industries;
  const lines: TipLine[] = [["被加税行业", `${row.taxed ? goods : 0} 个（样本内共 ${row.industries} 个）`]];
  // "其中" right under the taxed industries it splits; the non-goods line after it, so it is not read as their part.
  if (row.taxed && row.exposed_industries < goods) {
    lines.push(["其中 X > 0", `${row.exposed_industries} 个`]);
    lines.push([`其余 ${goods - row.exposed_industries} 个`, "对美无出口：w = 0"]);
  }
  if (row.taxed && goods < row.industries) lines.push(["非货物行业", `${row.industries - goods} 个，不加税`]);
  return lines;
}

/** The hover and keyboard readout for one country (the aria label says the same in one sentence). */
export function countryTipLines(row: CountryRow, year: number, rule: Pick<TaxedRule, "year">): TipLine[] {
  return [
    ["", countryLabel(row.country)],
    [`${year} 年货物行业平均 X`, `${points(row.mean_exposure)} 个百分点`, row.taxed ? waveColor(row) : UNTAXED],
    ...countryIndustryLines(row),
    // The tariff starts in two waves: when this country's starts.
    ...(waveText(row) ? [["加税", waveText(row)] as TipLine] : []),
    goodsBalance(row, rule),
  ];
}

const WAVE_NAMES: Record<number, string> = { 1: "第一批", 2: "第二批" };

/** The bar colour of a taxed country: the second wave in dark amber, as on the steps 11–14 group chart. */
const waveColor = (row: Pick<CountryRow, "wave">) => (row.wave === 2 ? TAXED_LATER : TAXED);

/** "第二批，2019 年起" for a taxed country; empty for an untaxed one. */
const waveText = (row: Pick<CountryRow, "taxed" | "wave" | "start_year">) =>
  row.taxed && row.wave && row.start_year ? `${WAVE_NAMES[row.wave] ?? `第 ${row.wave} 批`}，${row.start_year} 年起` : "";

/** About how tall the readout is (a 12px padding, about 19px a line), to place it above a focused item. */
export function focusTipHeight(lines: readonly TipLine[]): number {
  return 16 + lines.length * 19;
}

/**
 * Step 10's whole-sample view: every taxed country's mean tariff exposure X in the last year as one ranked column of
 * horizontal bars, highest first (one column, so the list never reads as two groups to compare); the untaxed
 * countries, all at X = 0, are one labelled slate group of codes below. The chart is about all countries only: the
 * student's example has its own section and trend below. Every bar and code is a keyboard stop (one tab stop,
 * arrows move) with the same readout as hover; a collapsed table lists all countries.
 */
export function CountryExposureChart({ data, limit, selectedCountry, onSelectCountry }: {
  data: TeachingCountriesResponse;
  /** Show only the highest `limit` taxed countries until expanded (the full list is one click away). */
  limit?: number;
  /** Optional currently tracked example country code to highlight when interactive. */
  selectedCountry?: string;
  /** Optional click / Enter / Space handler to select an economy from any taxed bar or untaxed chip. */
  onSelectCountry?: (country: string) => void;
}) {
  const { wrapRef, Tip, show, showFor, hide } = useHoverTip();
  useEffect(() => { hide(); }, [data, limit, hide]);
  // The item the keyboard left off on, by country: an index would point elsewhere once the list is shortened.
  const [activeCountry, setActiveCountry] = useState<string | null>(null);
  const [tableOpen, setTableOpen] = useState(false);
  // The focused item draws its own ring (an SVG group shows no outline in every browser).
  const [focused, setFocused] = useState<number | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const nodeRefs = useRef<(Element & { focus: () => void } | null)[]>([]);
  const tableRef = useRef<HTMLDetailsElement>(null);
  const [expanded, setExpanded] = useState(false);
  // The button moves down by the length of the list it opened: after a click it is scrolled back into view, so the
  // focus on it stays visible (it ended about 150 px below a 900 px window).
  const expandRef = useRef<HTMLButtonElement | null>(null);
  const toggled = useRef(false);
  useEffect(() => {
    const button = expandRef.current;
    if (!toggled.current || !button) return;
    toggled.current = false;
    const scroller = button.closest<HTMLElement>(".content");
    const area = scroller ? scroller.getBoundingClientRect() : { top: 0, bottom: window.innerHeight };
    const box = button.getBoundingClientRect();
    // Opening pushes it below the window; closing can lift it above.
    const delta = box.bottom + 16 > area.bottom ? box.bottom + 16 - area.bottom : box.top - 16 < area.top ? box.top - 16 - area.top : 0;
    if (delta) (scroller ?? document.documentElement).scrollBy({ top: delta });
  }, [expanded]);
  const allTaxed = data.countries.filter((row) => row.taxed);
  const limited = limit != null && limit > 0 && allTaxed.length > limit && !expanded;
  const taxed = limited ? allTaxed.slice(0, limit) : allTaxed;
  // The waves present in the ranking, in order, with their size and start year.
  const waves = [...new Set(allTaxed.map((row) => row.wave))].sort().map((wave) => ({
    wave,
    count: allTaxed.filter((row) => row.wave === wave).length,
    start: allTaxed.find((row) => row.wave === wave)?.start_year,
  }));
  const untaxed = data.countries.filter((row) => !row.taxed);
  // Keyboard order: the taxed bars from the top, then the untaxed codes.
  const order = [...taxed, ...untaxed];
  // The one Tab stop: the country left off on while it is on screen (a shortened list or a closed readings table
  // hides it), else the first bar, so the chart can always be reached by Tab.
  const remembered = order.findIndex((row) => row.country === activeCountry);
  const activeIndex = remembered >= 0 && (remembered < taxed.length || tableOpen) ? remembered : 0;
  const rows = Math.max(taxed.length, 1);

  // Drawn at the card's width (600–1,100 units at 1:1), so the bars fill a wide card at the same text size.
  const [measure, measured] = useMeasuredWidth<HTMLDivElement>();
  const width = measured > 0 ? Math.round(Math.min(1100, Math.max(600, measured))) : 600;
  const labelW = 110, valueRoom = 44, rowH = 15, barH = 10, padT = 6, axisH = 34;
  const barW = width - labelW - valueRoom;
  const height = padT + rows * rowH + axisH;
  const { hi, ticks } = niceDomain(0, Math.max(...taxed.map((row) => row.mean_exposure * 100), 1), 4);
  const scale = (pp: number) => (pp / hi) * barW;

  const focusAt = (index: number) => {
    setActiveCountry(order[index]?.country ?? null);
    // The untaxed codes sit in the folded readings table: open it before focusing one of them.
    if (index >= taxed.length && tableRef.current && !tableRef.current.open) tableRef.current.open = true;
    nodeRefs.current[index]?.focus();
  };
  const onKeyDown = (event: KeyboardEvent, index: number) => {
    if ((event.key === "Enter" || event.key === " ") && onSelectCountry) {
      const target = order[index];
      if (target) {
        event.preventDefault();
        onSelectCountry(target.country);
      }
      return;
    }
    let next: number | undefined;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") next = Math.min(order.length - 1, index + 1);
    else if (event.key === "ArrowUp" || event.key === "ArrowLeft") next = Math.max(0, index - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = order.length - 1;
    if (next === undefined) return;
    event.preventDefault();
    focusAt(next);
  };
  const rule = data.taxed_rule;
  const tipLinesFor = (row: CountryRow): TipLine[] => {
    const base = countryTipLines(row, data.year, rule);
    return onSelectCountry ? [...base, ["操作", "点击设为上方例子"]] : base;
  };
  // The keyboard readout sits under an item in the upper half of the chart and above one in the lower half, so it
  // never covers the rule line and the table summary under the chart (it did for the last rows and the codes).
  const focusTip = (element: Element, lines: TipLine[]) => {
    const wrap = wrapRef.current?.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    if (wrap && wrap.height > 0 && rect.top < wrap.top + wrap.height / 2) {
      showFor(element, lines);
      return;
    }
    show({ clientX: rect.left + rect.width / 2, clientY: rect.top - focusTipHeight(lines) - 16 }, lines);
  };
  const interactive = Boolean(onSelectCountry);
  const itemProps = (row: CountryRow, index: number) => ({
    role: interactive ? "button" : "graphics-symbol",
    tabIndex: index === activeIndex ? 0 : -1,
    "aria-pressed": interactive && selectedCountry !== undefined ? selectedCountry === row.country : undefined,
    "aria-label": `${countryLabel(row.country)}：${waveText(row) ? `${waveText(row)}加税，` : ""}${data.year} 年各货物行业平均 X = ${points(row.mean_exposure)} 个百分点，${countryIndustryNote(row)}，${goodsBalanceText(row, rule)}；方向键切换国家${interactive ? "，回车选择该国" : ""}`,
    onClick: onSelectCountry ? () => { setActiveCountry(row.country); onSelectCountry(row.country); } : undefined,
    onMouseMove: (event: { clientX: number; clientY: number }) => {
      if (interactive) setHovered(row.country);
      show(event, tipLinesFor(row));
    },
    onMouseLeave: () => {
      if (interactive) setHovered(null);
      hide();
    },
    onKeyDown: (event: KeyboardEvent) => onKeyDown(event, index),
    onFocus: (event: { currentTarget: Element }) => {
      setActiveCountry(row.country);
      setFocused(index);
      focusTip(event.currentTarget, tipLinesFor(row));
    },
    onBlur: () => { setFocused(null); hide(); },
  });

  const bars = taxed.map((row, index) => {
    const y = padT + index * rowH;
    const pp = row.mean_exposure * 100;
    const isSelected = interactive && selectedCountry === row.country;
    const isHovered = interactive && hovered === row.country;
    return (
      <g key={row.country} data-country={row.country}
        ref={(node) => { nodeRefs.current[index] = node; }}
        className={`country-exposure-bar${interactive ? " is-interactive" : ""}${isSelected ? " is-selected" : ""}`}
        {...itemProps(row, index)}>
        {/* The whole row is the hit target, wider than the bar. */}
        <rect x={0} y={y} width={width} height={rowH} rx={4}
          fill={isSelected ? "#eef1ff" : isHovered ? "#f4f6fc" : "transparent"}
          stroke={focused === index ? "#4b47e0" : isSelected ? "#4b47e0" : "none"}
          strokeWidth={focused === index ? 1.5 : isSelected ? 1 : 0} />
        <text x={labelW - 6} y={y + rowH / 2 + 3.8} textAnchor="end" fontSize={11} fontWeight={isSelected ? 700 : 500} fill={isSelected ? "#2c2a86" : "#3a4050"}>{countryLabel(row.country)}</text>
        <rect x={labelW} y={y + (rowH - barH) / 2} width={Math.max(scale(pp), 1.5)} height={barH} rx={2} fill={waveColor(row)} data-wave={row.wave} />
        <text x={labelW + scale(pp) + 4} y={y + rowH / 2 + 3.6} fontSize={10.5} fill="#3a4050"
          style={{ fontVariantNumeric: "tabular-nums" }}>{points(row.mean_exposure)}</text>
      </g>
    );
  });

  const axis = (
    <g aria-hidden="true">
      {ticks.map((tick) => {
        const x = labelW + scale(tick);
        return <g key={tick}>
          <line x1={x} x2={x} y1={padT} y2={padT + rows * rowH} stroke={tick === 0 ? ZERO_LINE : "#eceef3"} strokeWidth={1} />
          <text x={x} y={padT + rows * rowH + 13} textAnchor="middle" fontSize={10} fill="#5f6677">{tick}</text>
        </g>;
      })}
    </g>
  );
  const top = taxed[0], bottom = taxed.at(-1);
  const summary = top && bottom
    ? `${limited ? `X 最高的 ${taxed.length} 个被加税国家（共 ${allTaxed.length} 个）` : `${taxed.length} 个被加税国家`}的关税暴露 X（${data.year} 年各货物行业平均，个百分点），从高到低：最高 ${countryLabel(top.country)} ${points(top.mean_exposure)}，最低 ${countryLabel(bottom.country)} ${points(bottom.mean_exposure)}；另有 ${untaxed.length} 国未被加税，X = 0`
    : `${untaxed.length} 国未被加税，X = 0`;
  const axisTitle = `${data.year} 年各货物行业平均 X（个百分点）`;

  return (
    <div ref={wrapRef} className="hover-wrap country-exposure">
      <div className="country-exposure-legend" aria-hidden="true">
        {waves.length > 1
          // Two waves: one colour each, both in one ranking.
          ? waves.map((wave) => (
            <span key={wave.wave}><i style={{ background: wave.wave === 2 ? TAXED_LATER : TAXED }} />{WAVE_NAMES[wave.wave] ?? `第 ${wave.wave} 批`}被加税（{wave.count} 国，{wave.start} 年起）</span>
          ))
          : <span><i style={{ background: TAXED }} />被加税（{allTaxed.length} 国，按 X 从高到低）</span>}
        <span><i className="line" style={{ background: UNTAXED }} />未被加税（{untaxed.length} 国，X = 0，列在读数表中）</span>
      </div>
      {taxed.length > 0 && (
        <div ref={measure}>
        {/* A group, not an image: its bars are focusable, and children of role=img are read as decoration. */}
        <svg viewBox={`0 0 ${width} ${height}`} role="group" aria-label={summary} style={{ display: "block", width: "100%", maxWidth: width, height: "auto" }}>
          {axis}
          {bars}
          <text x={labelW + barW / 2} y={height - 4} textAnchor="middle" fontSize={10.5} fill="#5f6677">{axisTitle}</text>
        </svg>
        </div>
      )}
      {limit != null && limit > 0 && allTaxed.length > limit && (
        <button type="button" ref={expandRef} className="secondary country-exposure-expand" aria-expanded={expanded}
          onClick={() => { toggled.current = true; setExpanded((value) => !value); }}>
          {expanded ? `只看 X 最高的 ${limit} 国` : `展开全部 ${allTaxed.length} 个被加税国家`}
        </button>
      )}
      {/* The rule and the imposer are stated once, in the policy line above the chart. */}
      <p className="country-exposure-note">
        {interactive
          ? "悬停或用方向键查看每个国家的 X 与对美货物顺差；点击或按回车切换上方跟踪例子。"
          : "悬停或用方向键查看每个国家的 X 与对美货物顺差。"}
      </p>
      <details className="country-exposure-table" ref={tableRef} onToggle={(event) => setTableOpen(event.currentTarget.open)}>
        <summary>{data.countries.length} 国读数表{untaxed.length ? `（含 ${untaxed.length} 国未被加税）` : ""}</summary>
      {untaxed.length > 0 && (
          <div className="country-exposure-untaxed" role="group" aria-label={`${untaxed.length} 国未被加税，X = 0`}>
            <b><i style={{ background: UNTAXED }} aria-hidden="true" />{untaxed.length} 国未被加税（X = 0）</b>
            <span className="country-exposure-codes">
              {untaxed.map((row, i) => {
                const index = taxed.length + i;
                const isSelected = interactive && selectedCountry === row.country;
                return (
                  <span key={row.country} data-country={row.country}
                    className={`${interactive ? "country-exposure-chip--interactive" : ""}${isSelected ? " is-selected" : ""}`.trim() || undefined}
                    ref={(node) => { nodeRefs.current[index] = node; }}
                    {...itemProps(row, index)}>
                    {row.country}
                  </span>
                );
              })}
            </span>
          </div>
        )}

        <ScrollableRegion className="table-wrap bounded-data-table" label={`${data.countries.length} 国读数表，可滚动`}>
          <table className="data-table">
            <thead><tr><th scope="col">国家</th><th scope="col" className="text-col">是否被加税</th><th scope="col">{data.year} 年各货物行业平均 X（个百分点）</th><th scope="col">X &gt; 0 的行业</th><th scope="col">{rule.year} 年对美货物顺差（负数为逆差）</th></tr></thead>
            <tbody>{data.countries.map((row) => <tr key={row.country}>
              <td>{countryLabel(row.country)}</td><td className="text-col">{row.taxed ? (waveText(row) ? `被加税（${waveText(row)}）` : "被加税") : "未被加税"}</td>
              <td>{points(row.mean_exposure)}</td><td>{row.exposed_industries}/{row.industries}</td>
              <td>{yiUsd(row.market_goods_surplus)}</td>
            </tr>)}</tbody>
          </table>
        </ScrollableRegion>
      </details>
      {Tip}
    </div>
  );
}
