import { useRef, useState, type KeyboardEvent } from "react";
import { LabeledControl } from "../../../a11y";
import { api } from "../../../api";
import type { Meta, NetworkData } from "../../../types";
import { countryLabel } from "../../../viz";
import { useHoverTip, type TipLine } from "../../../viz/hover";
import { CAT, REGION_OF, REGIONS, SEQ } from "../../../viz/shared";
import { thresholdedNetworkModel, type NetworkPartner } from "../../../viz/views/trade-network";
import { formatMetric } from "../../../format";
import { AsyncStateMessage, useAsync } from "../../shared";
import { IndicatorTrendChart } from "./indicator-charts";
import { Butterfly } from "./theme-charts";
import type { Row } from "./scaffold";

/* Step 9 贸易伙伴 view (design doc 4.6): the country-level trade network read three ways instead of as a
 * full node-link graph — an ego network of each selected economy's main partners, a partner table, and a
 * region-to-region flow matrix — plus the partner-concentration time series. Exploration only. */

const amount = (value: number) => formatMetric(value, "amount");
// The diagram shows as many partners as the list beside it starts with (前 10 个伙伴).
const TOP_PARTNERS = 10;
// Region outlines use their own colours, not the blue/teal of the selling and buying arrows.
const REGION_COLORS = ["#8e44ad", "#d35400", "#b7950b", "#2c3e50", "#c2417a", "#6b7385"];

export interface PartnerYear { year: number; partners: Record<string, NetworkPartner[]>; edges: NetworkData["edges"] }

/** Every partner list for every selected economy in every year; edges are kept for the region matrix. */
export function partnerYears(byYear: { year: number; data: NetworkData }[]): PartnerYear[] {
  return byYear.map(({ year, data }) => {
    const model = thresholdedNetworkModel(data.edges.filter((edge) => edge.source !== "ROW" && edge.target !== "ROW"), 0);
    return { year, partners: model.neighbors, edges: data.edges };
  });
}

/** Share of a country's partner flows (in + out) that its top-n partners carry. */
export function partnerConcentration(partners: NetworkPartner[] | undefined, top = 5): number | null {
  if (!partners?.length) return null;
  const total = partners.reduce((sum, partner) => sum + partner.total, 0);
  if (total <= 0) return null;
  return partners.slice(0, top).reduce((sum, partner) => sum + partner.total, 0) / total;
}

/** Region × region flow totals (seller rows, buyer columns), excluding ROW. */
export function regionMatrix(edges: NetworkData["edges"]): number[][] {
  const matrix = REGIONS.map(() => REGIONS.map(() => 0));
  for (const edge of edges) {
    const source = String(edge.source ?? ""), target = String(edge.target ?? "");
    const flow = edge.flow;
    if (!source || !target || source === "ROW" || target === "ROW" || typeof flow !== "number" || !Number.isFinite(flow) || flow <= 0) continue;
    matrix[REGION_OF[source] ?? 5][REGION_OF[target] ?? 5] += flow;
  }
  return matrix;
}

function FlowArrow({ x1, y1, x2, y2, width, color }: { x1: number; y1: number; x2: number; y2: number; width: number; color: string }) {
  const length = Math.hypot(x2 - x1, y2 - y1);
  const headStart = length - Math.max(10, width * 1.2);
  const halfHead = Math.max(4, width / 2 + 2);
  // One filled outline: a thick shaft cannot protrude through a separate marker,
  // and the head and shaft have the same opacity without a darker overlap.
  return <polygon
    points={`0,${-width / 2} ${headStart},${-width / 2} ${headStart},${-halfHead} ${length},0 ${headStart},${halfHead} ${headStart},${width / 2} 0,${width / 2}`}
    transform={`translate(${x1} ${y1}) rotate(${Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI})`}
    fill={color} fillOpacity={0.8}
  />;
}

function EgoNetwork({ country, partners, colorIndex, scaleMax, comparedCountries = [], onToggleCountry }: {
  country: string;
  partners: NetworkPartner[];
  colorIndex: number;
  scaleMax: number;
  comparedCountries?: readonly string[];
  onToggleCountry?: (country: string) => void;
}) {
  const { wrapRef, Tip, show, showFor, hide } = useHoverTip();
  // One Tab stop for the whole diagram (roving tabindex): the arrow keys move between partners.
  const [activeIndex, setActiveIndex] = useState(0);
  const nodeRefs = useRef<(SVGGElement | null)[]>([]);
  const top = [...partners].slice(0, TOP_PARTNERS).sort((a, b) => (REGION_OF[a.c] ?? 5) - (REGION_OF[b.c] ?? 5) || b.total - a.total);
  const W = 420, H = 320, cx = W / 2, cy = H / 2, R = 118;
  const width = (value: number) => 1 + (value / (scaleMax || 1)) * 9;
  const linesFor = (partner: NetworkPartner): TipLine[] => {
    const compared = comparedCountries.includes(partner.c);
    return [
      ["", `${countryLabel(country)} ↔ ${countryLabel(partner.c)} · ${REGIONS[REGION_OF[partner.c] ?? 5]}`],
      [`${countryLabel(country)} 卖给它（流出）`, amount(partner.outflow), CAT[0]],
      [`${countryLabel(country)} 从它买入（流入）`, amount(partner.inflow), CAT[1]],
      ["双向合计", amount(partner.total)],
      ...(onToggleCountry ? [["操作", compared ? "点击移出本步对比" : "点击加入本步对比"] as TipLine] : []),
    ];
  };
  if (!top.length) return <p role="status">{countryLabel(country)} 在该年没有贸易伙伴数据。</p>;
  const current = Math.min(activeIndex, top.length - 1);
  const onKeyDown = (event: KeyboardEvent<SVGGElement>, index: number) => {
    if ((event.key === "Enter" || event.key === " ") && onToggleCountry) {
      event.preventDefault();
      onToggleCountry(top[index].c);
      return;
    }
    let next: number | undefined;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % top.length;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index - 1 + top.length) % top.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = top.length - 1;
    if (next === undefined) return;
    event.preventDefault();
    setActiveIndex(next);
    nodeRefs.current[next]?.focus();
  };
  return (
    <div ref={wrapRef} className="hover-wrap">
      {/* The key is page text: as one SVG line it ran past the diagram's right edge. */}
      <p className="ego-network-key">线宽 = 各方向流量；蓝箭头 = {countryLabel(country)} 卖出，绿箭头 = {countryLabel(country)} 买入；伙伴按地理区域分组{onToggleCountry ? "；点击伙伴圆圈可加入或移出对比" : ""}</p>
      {/* Capped so a stacked (full-width) panel does not blow the 11-unit node labels up to page-heading size. */}
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${countryLabel(country)}与前 ${top.length} 个贸易伙伴的关系图；线宽表示各方向流量，箭头指向买方`} style={{ width: "100%", maxWidth: 560, margin: "0 auto", display: "block" }}>
        {top.map((partner, index) => {
          const angle = -Math.PI / 2 + (index / top.length) * Math.PI * 2;
          const x = cx + Math.cos(angle) * R, y = cy + Math.sin(angle) * R;
          const outWidth = width(partner.outflow), inWidth = width(partner.inflow);
          // Keep each arrowhead clear of the reverse flow, even for two thick arrows.
          const offset = Math.max(5, (outWidth + inWidth) / 4 + 2);
          const nx = -Math.sin(angle) * offset, ny = Math.cos(angle) * offset;
          const trim = 24;
          const sx = cx + Math.cos(angle) * trim, sy = cy + Math.sin(angle) * trim;
          const ex = x - Math.cos(angle) * trim, ey = y - Math.sin(angle) * trim;
          const compared = comparedCountries.includes(partner.c);
          return (
            <g key={partner.c} data-partner={partner.c}
              data-compared={compared ? "true" : undefined}
              ref={(node) => { nodeRefs.current[index] = node; }}
              role="graphics-symbol" tabIndex={index === current ? 0 : -1}
              aria-label={`${countryLabel(country)}的伙伴 ${index + 1}/${top.length}：${countryLabel(partner.c)}（${REGIONS[REGION_OF[partner.c] ?? 5]}）：流出 ${amount(partner.outflow)}，流入 ${amount(partner.inflow)}${onToggleCountry ? (compared ? "，已在对比中，按回车可移出" : "，按回车可加入对比") : ""}；方向键切换伙伴`}
              onClick={onToggleCountry ? () => onToggleCountry(partner.c) : undefined}
              onMouseMove={(event) => show(event, linesFor(partner))}
              onMouseLeave={hide}
              onKeyDown={(event) => onKeyDown(event, index)}
              onFocus={(event) => { setActiveIndex(index); showFor(event.currentTarget, linesFor(partner)); }}
              onBlur={hide}
              style={{ cursor: onToggleCountry ? "pointer" : "default" }}>
              {partner.outflow > 0 && <FlowArrow x1={sx + nx} y1={sy + ny} x2={ex + nx} y2={ey + ny} color={CAT[0]} width={outWidth} />}
              {partner.inflow > 0 && <FlowArrow x1={ex - nx} y1={ey - ny} x2={sx - nx} y2={sy - ny} color={CAT[1]} width={inWidth} />}
              <circle cx={x} cy={y} r={17} fill={compared ? "#eef3ff" : "#fff"} stroke={REGION_COLORS[REGION_OF[partner.c] ?? 5]} strokeWidth={compared ? 3 : 2} />
              <text x={x} y={y + 4} textAnchor="middle" fontSize={11} fontWeight={700} fill="#1b1f2b">{partner.c}</text>
            </g>
          );
        })}
        <circle cx={cx} cy={cy} r={24} fill={CAT[colorIndex]} />
        <text x={cx} y={cy + 4} textAnchor="middle" fontSize={12} fontWeight={700} fill="#fff">{country}</text>
      </svg>
      {/* The partner circles' outline colour is the partner's region. */}
      <div className="partner-region-legend" aria-label="伙伴圆圈边框颜色表示地理区域">
        {[...new Set(top.map((partner) => REGION_OF[partner.c] ?? 5))].sort((a, b) => a - b).map((region) => (
          <span key={region}><i style={{ borderColor: REGION_COLORS[region] }} aria-hidden="true" />{REGIONS[region]}</span>
        ))}
      </div>
      {Tip}
    </div>
  );
}

function RegionMatrix({ matrix, year }: { matrix: number[][]; year: number }) {
  const [mode, setMode] = useState<"amount" | "share">("amount");
  const max = Math.max(1, ...matrix.flat());
  return (
    <>
    <div className="controls">
      <LabeledControl label="区域矩阵读数">{(id) => <select id={id} value={mode} onChange={(event) => setMode(event.target.value as typeof mode)}>
        <option value="amount">贸易金额</option>
        <option value="share">占卖方区域流出的比重</option>
      </select>}</LabeledControl>
    </div>
    <p className="muted">{mode === "amount"
      ? "底色越深，金额越大；使用平方根色阶增强小额贸易的颜色差异，单元格显示实际金额。"
      : "每行合计为 100%，表示该卖方区域的贸易流向；底色由浅到深表示 0%–100%，悬停可查金额。"}</p>
    <table className="region-matrix data-table" aria-describedby="region-matrix-note">
      <caption style={{ textAlign: "left", padding: "6px 0", color: "#3a4050" }}>{year} 年区域间贸易流（每行是卖方区域，每列是买方区域；{mode === "amount" ? "百万美元" : "%"}，不含“世界其他地区”）</caption>
      <thead>
        <tr><th scope="col">卖方 ＼ 买方</th>{REGIONS.map((region) => <th key={region} scope="col">{region}</th>)}</tr>
      </thead>
      <tbody>
        {matrix.map((row, i) => (
          <tr key={REGIONS[i]}>
            <th scope="row">{REGIONS[i]}</th>
            {row.map((value, j) => {
              const total = row.reduce((sum, cell) => sum + cell, 0);
              const share = total > 0 ? value / total : null;
              const intensity = mode === "amount" ? Math.sqrt(value / max) : share ?? 0;
              const index = Math.max(0, Math.min(SEQ.length - 1, Math.ceil(intensity * (SEQ.length - 1))));
              return (
                <td key={REGIONS[j]} style={{ background: SEQ[index], color: index >= 4 ? "#fff" : "#1b1f2b", textAlign: "right", fontVariantNumeric: "tabular-nums", fontWeight: i === j ? 700 : 400 }}
                  title={`${REGIONS[i]} → ${REGIONS[j]}：${amount(value)} 百万美元；占该卖方区域流出 ${share === null ? "无法计算" : formatMetric(share, "pct")}`}>
                  {mode === "amount" ? amount(value) : share === null ? "—" : formatMetric(share, "pct")}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
    </>
  );
}

export function TradePartners({ meta, countries, year, onYear, onToggleCountry }: {
  meta: Meta;
  countries: string[];
  year: number;
  onYear: (year: number) => void;
  /** Optional click/keyboard toggle to add or remove a partner from the step's compared countries. */
  onToggleCountry?: (country: string) => void;
}) {
  const years = [...meta.years].sort((a, b) => a - b);
  const query = useAsync(
    async () => partnerYears(await Promise.all(years.map(async (value) => ({ year: value, data: await api.network(value) })))),
    [years.join(",")],
  );
  const [limit, setLimit] = useState<10 | 200>(10);
  if (query.status !== "success" || !query.data) {
    return <AsyncStateMessage status={query.status} error={query.error} loadingLabel="加载各年贸易网络…" onRetry={query.retry} />;
  }
  const current = query.data.find((item) => item.year === year) ?? query.data[query.data.length - 1];
  const scaleMax = Math.max(1, ...countries.flatMap((country) => (current.partners[country] ?? []).slice(0, TOP_PARTNERS).flatMap((partner) => [partner.inflow, partner.outflow])));
  const listScaleMax = Math.max(1, ...countries.flatMap((country) => (current.partners[country] ?? []).slice(0, limit).flatMap((partner) => [partner.inflow, partner.outflow])));
  const concentrationRows: Row[] = countries.flatMap((country) =>
    query.data!.map((item) => ({ country, year: item.year, concentration: partnerConcentration(item.partners[country]) })),
  );
  return (
    <div>
      <div className="controls">
        <LabeledControl label="贸易伙伴年份">
          {(id) => (
            <select id={id} value={year} onChange={(event) => onYear(Number(event.target.value))}>
              {years.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          )}
        </LabeledControl>
        <LabeledControl label="伙伴榜范围">
          {(id) => (
            <select id={id} value={limit} onChange={(event) => setLimit(Number(event.target.value) as 10 | 200)}>
              <option value={10}>前 10 个伙伴</option>
              <option value={200}>全部伙伴</option>
            </select>
          )}
        </LabeledControl>
      </div>
      <p className="muted" id="region-matrix-note">
        几乎每两个国家之间都有贸易，所以“介数”这类只看连接的指标在国家层面几乎没有区分度（国家层介数均为 0）；本步的网络指标改在“国家×行业”层面计算。这里只看：主要伙伴、买卖方向、各区域之间的流向。
        本视角与全球贸易网络图均只比较具名经济体，排除 ROW（世界其他地区余项）；伙伴集中度的分母也不含 ROW。
      </p>
      {countries.length > 1 && <p className="muted">所选国家的伙伴榜共用金额刻度，相同条长表示相同金额；关系图的箭头粗细也使用共同尺度。</p>}
      <div className={`comparison-facets ${countries.length > 2 ? "comparison-facets--stacked" : "comparison-facets--roomy"}`}>
        {countries.map((country, index) => {
          const partners = current.partners[country] ?? [];
          return (
            <section key={country} className="comparison-facet">
              <h4>{countryLabel(country)} · {current.year} · 主要贸易伙伴</h4>
              {/* Keyed by year: a readout left open must not show last year's flows. */}
              <EgoNetwork
                key={current.year}
                country={country}
                partners={partners}
                colorIndex={index}
                scaleMax={scaleMax}
                comparedCountries={countries}
                onToggleCountry={onToggleCountry}
              />
              <Butterfly
                key={`${current.year}:${limit}`}
                title={`${countryLabel(country)} 伙伴榜`}
                unit="百万美元"
                scaleMax={listScaleMax}
                leftLabel="进口（从该伙伴买入）"
                rightLabel="出口（卖给该伙伴）"
                rows={partners.slice(0, limit).map((partner) => ({ key: partner.c, label: countryLabel(partner.c), left: partner.inflow, right: partner.outflow }))}
              />
            </section>
          );
        })}
      </div>
      <h4>伙伴集中度 · 前 5 个伙伴占该国与具名经济体双向流量的比重（不含 ROW）</h4>
      <IndicatorTrendChart
        rows={concentrationRows}
        countries={countries}
        years={years}
        metric="concentration"
        label="前 5 伙伴集中度"
        unit="%"
        mode="context"
      />
      <RegionMatrix matrix={regionMatrix(current.edges)} year={current.year} />
    </div>
  );
}
