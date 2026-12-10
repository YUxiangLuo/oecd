import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  ObservedIndustryTrendsCard,
  TeachingIndustryExposureChart,
  TeachingIndustryTrendsPanel,
  type ObservedIndustryMetric,
  type ObservedIndustryRow,
  type ObservedIndustryTrendsResponse,
  type ObservedPostWindow,
  type TeachingIndustriesResponse,
  type TeachingIndustryChangePoint,
  type TeachingIndustryRow,
} from "./industry-trends";

afterEach(cleanup);

function makeObservedRow(
  industry: string,
  group: "goods" | "services",
  delta: number | null,
  extra: Partial<ObservedIndustryRow> = {},
): ObservedIndustryRow {
  const pre = delta === null ? null : 0.25;
  const post = delta === null ? null : 0.25 + delta;
  return {
    industry,
    group,
    pre_mean: pre,
    post_mean: post,
    delta,
    pct_change: pre && delta !== null ? delta / pre : null,
    rank_value: delta,
    series: [
      { year: 2016, value: pre },
      { year: 2017, value: pre },
      { year: 2018, value: post !== null ? post + 0.005 : null },
      { year: 2019, value: post },
      { year: 2020, value: post !== null ? post - 0.004 : null },
    ],
    has_negative_sva: false,
    excluded_reason: delta === null ? "无出口" : null,
    ...extra,
  };
}

function makeObservedResponse(
  params: { country: string; metric: ObservedIndustryMetric; postWindow: ObservedPostWindow },
): ObservedIndustryTrendsResponse {
  if (params.country === "USA" && params.metric === "export_exposure_usa") {
    return {
      data_kind: "observed_oecd_icio",
      disclaimer: "数据来自 OECD ICIO（2023 版，2016–2020 现价），仅供描述性观察。",
      country: "USA",
      scope: "country",
      metric: "export_exposure_usa",
      metric_label: "对美出口占比",
      unit: "%",
      delta_unit: "pp",
      years: [2016, 2017, 2018, 2019, 2020],
      pre_years: [2016, 2017],
      post_years: params.postWindow === "pre_covid" ? [2018, 2019] : [2018, 2019, 2020],
      post_window: params.postWindow,
      pre_covid_supported: true,
      covid_year: 2020,
      included_country_count: 1,
      excluded_countries: [],
      unavailable_reason: "美国是“对美出口占比”的目标市场，不向自身出口；请切换总出口额或 GVC 指标，或选择其他经济体。",
      default_trend_industries: [],
      summary: {
        goods_pre: null,
        goods_post: null,
        goods_delta: null,
        goods_pct_change: null,
        services_pre: null,
        services_post: null,
        services_delta: null,
        services_pct_change: null,
        valid_industries: 0,
        excluded_industries: 12,
        negative_sva_count: 0,
        negative_sva_notes: [],
      },
      industries: [],
    };
  }

  const rows: ObservedIndustryRow[] = [
    makeObservedRow("C26", "goods", -0.052),
    makeObservedRow("C29", "goods", -0.047),
    makeObservedRow("C16", "goods", -0.042),
    makeObservedRow("C27", "goods", -0.019),
    makeObservedRow("C24", "goods", -0.014),
    makeObservedRow("C28", "goods", -0.012),
    makeObservedRow("C13T15", "goods", -0.011),
    makeObservedRow("C22", "goods", 0.009),
    makeObservedRow("J62_63", "services", 0.025),
    makeObservedRow("K", "services", -0.018),
    makeObservedRow("M", "services", 0.008),
    makeObservedRow("H51", "services", -0.006, {
      has_negative_sva: params.metric === "3b_VA_GVC_C_share" && params.postWindow === "full",
    }),
    makeObservedRow("T", "services", null, { excluded_reason: "无出口" }),
  ];

  const isPctChange = params.metric === "gross_exports" || params.metric === "weighted_degree";
  const isLength = params.metric === "PLv_GVC";
  return {
    data_kind: "observed_oecd_icio",
    disclaimer: "数据来自 OECD ICIO（2023 版，2016–2020 现价），仅供描述性观察。",
    country: params.country,
    scope: params.country === "GLOBAL" ? "global_named" : "country",
    metric: params.metric,
    metric_label: isPctChange ? "总出口额" : isLength ? "前向 GVC 段长度" : "对美出口占比",
    unit: isPctChange ? "百万美元" : isLength ? "长度单位" : "%",
    delta_unit: isPctChange ? "pct_change" : isLength ? "length" : "pp",
    years: [2016, 2017, 2018, 2019, 2020],
    pre_years: [2016, 2017],
    post_years: params.postWindow === "pre_covid" ? [2018, 2019] : [2018, 2019, 2020],
    post_window: params.postWindow,
    pre_covid_supported: true,
    covid_year: 2020,
    included_country_count: params.country === "GLOBAL" ? 75 : 1,
    excluded_countries: params.country === "GLOBAL" ? ["ROW", "USA"] : [],
    unavailable_reason: null,
    default_trend_industries: ["C26", "C29", "C24", "J62_63"],
    summary: {
      goods_pre: 0.209,
      goods_post: 0.19,
      goods_delta: -0.019,
      goods_pct_change: -0.091,
      services_pre: 0.169,
      services_post: 0.156,
      services_delta: -0.013,
      services_pct_change: -0.077,
      valid_industries: 12,
      excluded_industries: 1,
      negative_sva_count: params.metric === "3b_VA_GVC_C_share" && params.postWindow === "full" ? 2 : 0,
      negative_sva_notes:
        params.metric === "3b_VA_GVC_C_share" && params.postWindow === "full" ? ["ITA·C19 (2020)", "FIN·H51 (2020)"] : [],
    },
    industries: rows,
  };
}

function makeTeachingRow(
  industry: string,
  group: "goods" | "services",
  xLast: number,
  deltaTrade: number,
  deltaNet: number,
): TeachingIndustryRow {
  const mkStats = (d: number) => ({
    pre_mean: 0.3,
    post_mean: 0.3 + d * 0.7,
    last_value: 0.3 + d,
    delta_post: d * 0.7,
    delta_last: d,
    series: [
      { year: 2016, change: 0 },
      { year: 2017, change: 0 },
      { year: 2018, change: d * 0.5 },
      { year: 2019, change: d * 0.8 },
      { year: 2020, change: d },
    ],
  });
  return {
    industry,
    group,
    n_countries: 37,
    mean_w: group === "goods" ? xLast * 4 : 0.12,
    mean_x_last: xLast,
    outcomes: {
      trade: mkStats(deltaTrade),
      production: mkStats(deltaTrade * 0.75),
      length: mkStats(deltaTrade * 3.2),
      network: mkStats(deltaNet),
    },
  };
}

function makeTeachingResponse(
  country?: string,
  meta?: { wave?: number | null; taxed?: boolean | null; startYear?: number | null },
): TeachingIndustriesResponse {
  const rows: TeachingIndustryRow[] = [
    makeTeachingRow("A03", "goods", 0.1096, -0.1118, -787),
    makeTeachingRow("C21", "goods", 0.0747, -0.0912, -648),
    makeTeachingRow("C31T33", "goods", 0.0538, -0.0806, -566),
    makeTeachingRow("C13T15", "goods", 0.0429, -0.0733, -515),
    makeTeachingRow("C29", "goods", 0.0407, -0.0735, -514),
    makeTeachingRow("C26", "goods", 0.0355, -0.0693, -493),
    makeTeachingRow("C24", "goods", 0.0277, -0.0665, -460),
    makeTeachingRow("C27", "goods", 0.032, -0.068, -475),
    makeTeachingRow("C28", "goods", 0.034, -0.07, -488),
    makeTeachingRow("C25", "goods", 0.0345, -0.0697, -486),
    makeTeachingRow("C22", "goods", 0.0378, -0.0711, -505),
    makeTeachingRow("C16", "goods", 0.0372, -0.0724, -494),
    makeTeachingRow("B07_08", "goods", 0.0054, -0.0528, -371),
    makeTeachingRow("J62_63", "services", 0, -0.0502, -348),
    makeTeachingRow("K", "services", 0, -0.0501, -347),
    makeTeachingRow("M", "services", 0, -0.0499, -346),
  ];

  const series = (d: number) => [
    { year: 2016, change: 0.001 },
    { year: 2017, change: -0.001 },
    { year: 2018, change: d * 0.6 },
    { year: 2019, change: d * 0.85 },
    { year: 2020, change: d },
  ];

  const groupCurves: Record<string, TeachingIndustryChangePoint[]> = country
    ? { country_goods: series(-0.137), country_services: series(-0.046) }
    : {
        wave1_goods: series(-0.0986),
        wave1_services: series(-0.068),
        wave2_goods: series(-0.0545),
        wave2_services: series(-0.0399),
        untaxed_goods: series(-0.038),
        untaxed_services: series(-0.0384),
      };

  return {
    version: "step10-tariff-teaching-v13",
    data_kind: "simulated_teaching_v13",
    disclaimer: "课程关税实验数据集：X、模拟宏观控制变量与各 Y 按课程数据契约生成，不是 OECD 发布结果。",
    generated_data_note: "关税情景、控制变量和步骤 11–14 的 Y 都由课程生成。",
    country: country ?? null,
    country_wave: meta?.wave !== undefined ? meta.wave : country ? 1 : null,
    country_taxed: meta?.taxed !== undefined ? meta.taxed : country ? true : null,
    country_start_year: meta?.startYear !== undefined ? meta.startYear : country ? 2018 : null,
    industry_scope: country ? "country" : "taxed_countries",
    years: [2016, 2017, 2018, 2019, 2020],
    pre_years: [2016, 2017],
    post_years: [2018, 2019, 2020],
    policy_year: 2018,
    policy_years: [2018, 2019],
    excluded_note: "首年无出口或指标无法计算的行业（如 T 雇主家庭活动）不进入教学回归样本。",
    sample: {
      countries: 75,
      taxed_countries: 37,
      untaxed_countries: 38,
      first_wave_countries: 14,
      second_wave_countries: 23,
      industries: rows.length,
      goods_industries: 13,
      services_industries: 3,
    },
    outcome_meta: {
      trade: { key: "FVA_share", label: "外国增加值项占比", kind: "share", unit: "比例（展示为百分点）" },
      production: { key: "3b_VA_GVC_C_share", label: "复杂 GVC 生产份额", kind: "share", unit: "比例（展示为百分点）" },
      length: { key: "PLv_GVC", label: "前向 GVC 段长度", kind: "length", unit: "长度单位" },
      network: { key: "weighted_degree", label: "加权总度", kind: "network", unit: "中心性单位" },
    },
    summary: {
      trade: {
        goods_delta_post: -0.0496,
        services_delta_post: -0.0342,
        goods_minus_services_post: -0.0154,
        goods_delta_last: -0.0714,
        services_delta_last: -0.0502,
        goods_minus_services_last: -0.0212,
      },
      production: {
        goods_delta_post: -0.0368,
        services_delta_post: -0.0258,
        goods_minus_services_post: -0.011,
        goods_delta_last: -0.0532,
        services_delta_last: -0.0381,
        goods_minus_services_last: -0.0151,
      },
      length: {
        goods_delta_post: -0.19,
        services_delta_post: -0.14,
        goods_minus_services_post: -0.05,
        goods_delta_last: -0.28,
        services_delta_last: -0.21,
        goods_minus_services_last: -0.07,
      },
      network: {
        goods_delta_post: -353,
        services_delta_post: -239,
        goods_minus_services_post: -114,
        goods_delta_last: -501,
        services_delta_last: -346,
        goods_minus_services_last: -155,
      },
    },
    sector_group_trends: {
      trade: groupCurves,
      production: groupCurves,
      length: groupCurves,
      network: groupCurves,
    },
    industries: rows,
  };
}

test("ObservedIndustryTrendsCard defaults to CHN, export_exposure_usa, pre_covid and supports tab/filter/pin flow", async () => {
  const calls: Array<{ country: string; metric: ObservedIndustryMetric; postWindow: ObservedPostWindow }> = [];
  const fetchTrends = async (params: { country: string; metric: ObservedIndustryMetric; postWindow: ObservedPostWindow }) => {
    calls.push(params);
    return makeObservedResponse(params);
  };

  render(
    <ObservedIndustryTrendsCard
      availableCountries={["CHN", "CAN", "VNM", "MEX", "DEU", "USA", "ROW"]}
      fetchTrends={fetchTrends}
      exampleCountry="CAN"
    />,
  );

  await waitFor(() => expect(screen.getByText(/OECD ICIO 真实观测/)).toBeTruthy());
  expect(calls[0]).toEqual({ country: "CHN", metric: "export_exposure_usa", postWindow: "pre_covid" });

  // Default ranking shows top 10 bars + expand button for all 12 valid industries
  await waitFor(() => expect(document.querySelectorAll("g.ind-trends-bar-row")).toHaveLength(10));
  fireEvent.click(screen.getByRole("button", { name: "展开全部 12 个有效行业" }));
  expect(document.querySelectorAll("g.ind-trends-bar-row")).toHaveLength(12);

  // Filter to services only (4 valid services in fixture; T excluded)
  fireEvent.click(screen.getByRole("button", { name: "服务与非货物 D–T" }));
  expect(document.querySelectorAll("g.ind-trends-bar-row")).toHaveLength(4);
  fireEvent.click(screen.getByRole("button", { name: "全部" }));

  // Pin 5th industry (C16) then try pinning 6th (C27) -> respects 5-series cap
  fireEvent.click(document.querySelector('g[data-industry="C16"]')!);
  expect(screen.getByText(/已将 C16 木材制品 加入多行业走势对比（5\/5）/)).toBeTruthy();
  fireEvent.click(document.querySelector('g[data-industry="C27"]')!);
  expect(screen.getByText(/最多同时对比 5 个行业/)).toBeTruthy();

  // Switch to Tab 2 (多行业历年走势) -> renders 5 SVG trend lines + 2018/2020 markers + YEAR_2020_NOTE
  fireEvent.click(screen.getByRole("tab", { name: /多行业历年走势/ }));
  expect(document.querySelectorAll("g[data-industry-line]")).toHaveLength(5);
  expect(document.querySelector('g[data-tariff-marker="2018"]')).not.toBeNull();
  expect(document.querySelector('g[data-covid-marker="2020"]')).not.toBeNull();
  expect(screen.getByText(/2020 年为现价且受疫情期外推影响/)).toBeTruthy();

  // Sync to exampleCountry ("CAN") chip triggers fetch for CAN
  fireEvent.click(screen.getByRole("button", { name: /同步例子国（CAN 加拿大）/ }));
  await waitFor(() => expect(calls.at(-1)?.country).toBe("CAN"));
});

test("ObservedIndustryTrendsCard falls back to GLOBAL when CHN absent and handles USA unavailable_reason + full window", async () => {
  const calls: Array<{ country: string; metric: ObservedIndustryMetric; postWindow: ObservedPostWindow }> = [];
  const fetchTrends = async (params: { country: string; metric: ObservedIndustryMetric; postWindow: ObservedPostWindow }) => {
    calls.push(params);
    return makeObservedResponse(params);
  };

  render(
    <ObservedIndustryTrendsCard
      availableCountries={["AUS", "CAN", "USA"]}
      fetchTrends={fetchTrends}
    />,
  );

  // Without CHN in availableCountries, defaults cleanly to GLOBAL
  await waitFor(() => expect(calls[0]?.country).toBe("GLOBAL"));
  // Only quick chips present in availableCountries (+ GLOBAL) are shown
  expect(screen.queryByRole("button", { name: "中国" })).toBeNull();
  expect(screen.getByRole("button", { name: "加拿大" })).toBeTruthy();

  // Clicking USA with export_exposure_usa shows unavailable_reason + 1-click switch to gross_exports
  fireEvent.click(screen.getByRole("button", { name: "美国" }));
  await waitFor(() => expect(screen.getByText(/目标市场，不向自身出口/)).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "切换为总出口额变化率" }));
  await waitFor(() => expect(calls.at(-1)).toEqual({ country: "USA", metric: "gross_exports", postWindow: "pre_covid" }));

  // Switch to full window (2018-2020): gross_exports does NOT claim negative-SVA share exclusion; 3b_VA_GVC_C_share does.
  fireEvent.click(screen.getByRole("button", { name: "2018–2020（含 2020 疫情年）" }));
  await waitFor(() => expect(calls.at(-1)).toEqual({ country: "USA", metric: "gross_exports", postWindow: "full" }));
  expect(screen.queryByText(/负增加值（SVA < 0）/)).toBeNull();
  fireEvent.change(screen.getByLabelText("真实观测指标"), { target: { value: "3b_VA_GVC_C_share" } });
  await waitFor(() => expect(screen.getByText(/负增加值（SVA < 0）/)).toBeTruthy());
});

test("ObservedIndustryTrendsCard shows retryable error state on fetch failure", async () => {
  let attempt = 0;
  const fetchTrends = async (params: { country: string; metric: ObservedIndustryMetric; postWindow: ObservedPostWindow }) => {
    attempt += 1;
    if (attempt === 1) throw new Error("网络异常");
    return makeObservedResponse(params);
  };

  render(<ObservedIndustryTrendsCard availableCountries={["CHN", "USA"]} fetchTrends={fetchTrends} />);
  await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(document.querySelectorAll("g.ind-trends-bar-row").length).toBeGreaterThan(0));
});

test("TeachingIndustryExposureChart renders ranked goods vs exempt services and invokes onSelectIndustry on click and Enter", () => {
  const picked: string[] = [];
  const data = makeTeachingResponse();
  render(<TeachingIndustryExposureChart data={data} limit={15} onSelectIndustry={(code) => picked.push(code)} />);

  expect(document.querySelectorAll("g.ind-trends-bar-row")).toHaveLength(15);
  fireEvent.click(screen.getByRole("button", { name: "展开全部 16 个行业" }));
  expect(document.querySelectorAll("g.ind-trends-bar-row")).toHaveLength(16);

  // Click A03 bar and press Enter on C29 bar
  fireEvent.click(document.querySelector('g[data-industry="A03"]')!);
  fireEvent.keyDown(document.querySelector('g[data-industry="C29"]')!, { key: "Enter" });
  expect(picked).toEqual(["A03", "C29"]);

  // Filter to exempt services
  fireEvent.click(screen.getByRole("button", { name: /非货物 D–S/ }));
  expect(document.querySelectorAll("g.ind-trends-bar-row")).toHaveLength(3);
});

test("TeachingIndustryTrendsPanel lazy-loads, plots GroupChangeChart, handles USA fallback, and preserves Step 14 模拟分数单位", async () => {
  const fetched: Array<string | undefined> = [];
  const fetcher = async (country?: string) => {
    fetched.push(country);
    return makeTeachingResponse(country);
  };

  // Step 14 (network) with USA exampleCountry -> disables example scope, shows note, keeps 模拟分数单位
  const view = render(
    <TeachingIndustryTrendsPanel
      outcome="network"
      fetchTeachingIndustries={fetcher}
      exampleCountry="USA"
    />,
  );

  await waitFor(() => expect(screen.getAllByText(/模拟分数单位/).length).toBeGreaterThan(0));
  expect(fetched).toEqual([undefined]);
  expect(screen.getByText(/美国是加征关税的一方/)).toBeTruthy();
  expect(screen.getByRole("button", { name: /步骤 10 例子国/ }).hasAttribute("disabled")).toBe(true);
  // Upper GroupChangeChart renders 4 group lines
  expect(document.querySelectorAll(".group-change-chart g[data-line]")).toHaveLength(4);
  // Lower bar chart defaults to top 12 + expand to 16
  expect(document.querySelectorAll("g.ind-trends-bar-row")).toHaveLength(12);
  fireEvent.click(screen.getByRole("button", { name: "展开全部 16 个行业" }));
  expect(document.querySelectorAll("g.ind-trends-bar-row")).toHaveLength(16);
  // Sort by |ΔY| toggle works cleanly
  fireEvent.click(screen.getByRole("button", { name: "按 |ΔY| 排序" }));
  expect(document.querySelectorAll("g.ind-trends-bar-row")[0]?.getAttribute("data-industry")).toBe("A03");

  // Re-render for Step 11 (trade) with valid CAN exampleCountry -> can switch scope to CAN
  view.rerender(
    <TeachingIndustryTrendsPanel
      outcome="trade"
      fetchTeachingIndustries={fetcher}
      exampleCountry="CAN"
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /步骤 10 例子国（CAN 加拿大）/ }));
  await waitFor(() => expect(fetched.at(-1)).toBe("CAN"));
  await waitFor(() => expect(document.querySelectorAll(".group-change-chart g[data-line]")).toHaveLength(2));
});

test("TeachingIndustryTrendsPanel keeps 2016–2017 baseline, honest untaxed copy, and non-truncating line labels for AUS and Wave-2 COL", async () => {
  const fetcher = async (country?: string) => {
    if (country === "AUS") return makeTeachingResponse("AUS", { wave: 0, taxed: false, startYear: null });
    if (country === "COL") return makeTeachingResponse("COL", { wave: 2, taxed: true, startYear: 2019 });
    return makeTeachingResponse(country);
  };

  // Untaxed AUS: baseline stays 2016–2017 (never 2016–2016), title & goods legend never say 受加税 / 加税 25%
  const view = render(
    <TeachingIndustryTrendsPanel
      outcome="trade"
      fetchTeachingIndustries={fetcher}
      exampleCountry="AUS"
    />,
  );
  await waitFor(() => expect(screen.getByRole("button", { name: /步骤 10 例子国（AUS 澳大利亚）/ })).toBeTruthy());
  fireEvent.click(screen.getByRole("button", { name: /步骤 10 例子国（AUS 澳大利亚）/ }));

  await waitFor(() => expect(view.container.textContent).toContain("AUS 澳大利亚：货物（未被加税）与非货物（X=0）"));
  expect(view.container.textContent).not.toContain("AUS 澳大利亚：货物（受加税）");
  expect(view.container.textContent).toContain("纵轴：相对 2016–2017 年平均水平的变化（百分点）");
  expect(view.container.textContent).not.toContain("2016–2016");
  expect(view.container.textContent).toContain("货物（A–C，未被加税，X=0）");
  expect(view.container.textContent).not.toContain("货物（A–C，加税 25%）");
  // Short line end labels avoid ellipsis inside GroupChangeChart's right margin
  const ausEndLabels = Array.from(document.querySelectorAll(".group-change-chart g[data-line] > text")).map((n) => n.firstChild?.textContent);
  expect(ausEndLabels).toEqual(["货物（A–C）", "非货物（X=0）"]);

  // Wave-2 COL (startYear = 2019): baseline stays 2016–2017 (never 2016–2018), marker shows 2019 年加税
  view.rerender(
    <TeachingIndustryTrendsPanel
      outcome="trade"
      fetchTeachingIndustries={fetcher}
      exampleCountry="COL"
    />,
  );
  await waitFor(() => expect(view.container.textContent).toContain("COL 哥伦比亚：货物（受加税）与非货物（X=0）"));
  expect(view.container.textContent).toContain("纵轴：相对 2016–2017 年平均水平的变化（百分点）");
  expect(view.container.textContent).not.toContain("2016–2018");
  expect(view.container.textContent).toContain("2019 年加税");
  expect(view.container.textContent).toContain("货物（A–C，加税 25%）");
  const colEndLabels = Array.from(document.querySelectorAll(".group-change-chart g[data-line] > text")).map((n) => n.firstChild?.textContent);
  expect(colEndLabels).toEqual(["货物（A–C）", "非货物（X=0）"]);
});

test("P2-09 & P2-11: TeachingIndustryTrendsPanel skips null delta_last bars and renders — for untaxed null post stats; ObservedIndustryTrendsCard tabs support WAI-ARIA keyboard navigation", async () => {
  const fetcher = async (country?: string) => {
    const base = makeTeachingResponse(country ?? "AUS", { wave: 0, taxed: false, startYear: null });
    base.post_years = [];
    base.summary.trade = {
      goods_delta_post: null,
      services_delta_post: null,
      goods_minus_services_post: null,
      goods_delta_last: -0.041,
      services_delta_last: -0.032,
      goods_minus_services_last: -0.009,
    };
    base.industries = base.industries.map((row, idx) => ({
      ...row,
      outcomes: {
        ...row.outcomes,
        trade: {
          ...row.outcomes.trade,
          post_mean: null,
          delta_post: null,
          delta_last: idx === 0 ? null : row.outcomes.trade.delta_last,
        },
      },
    }));
    return base;
  };

  const view = render(
    <TeachingIndustryTrendsPanel
      outcome="trade"
      fetchTeachingIndustries={fetcher}
      exampleCountry="AUS"
    />,
  );
  fireEvent.click(await screen.findByRole("button", { name: /步骤 10 例子国（AUS 澳大利亚）/ }));
  await waitFor(() => expect(view.container.textContent).toContain("该经济体未被加税，加税后均值 ΔY 为 —"));

  // Row 0 (A03) had delta_last: null -> omitted from SVG bars, never rendered as 0 / +0.00!
  expect(view.container.querySelector('g.ind-trends-bar-row[data-industry="A03"]')).toBeNull();
  // In the readings table, A03 keeps — for both 末年 ΔY and 加税后均值 ΔY, and all untaxed rows show — for 加税后均值 ΔY
  const tableRows = [...view.container.querySelectorAll(".ind-trends-table-details tbody tr")];
  expect(tableRows[0]?.children[3]?.textContent).toBe("—");
  expect(tableRows[0]?.children[4]?.textContent).toBe("—");
  expect(tableRows[1]?.children[4]?.textContent).toBe("—");

  cleanup();

  // ObservedIndustryTrendsCard WAI-ARIA keyboard tab navigation
  render(
    <ObservedIndustryTrendsCard
      availableCountries={["CHN", "USA"]}
      fetchTrends={async (params) => makeObservedResponse(params)}
    />,
  );
  const tablist = await screen.findByRole("tablist", { name: "真实行业变化视图" });
  const tabs = [...tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  expect(tabs).toHaveLength(2);
  expect(tabs[0].tabIndex).toBe(0);
  expect(tabs[1].tabIndex).toBe(-1);
  const panel0 = screen.getByRole("tabpanel");
  expect(tabs[0].getAttribute("aria-controls")).toBe(panel0.id);
  expect(panel0.getAttribute("aria-labelledby")).toBe(tabs[0].id);
  expect(panel0.textContent).toContain("前后期均值变化（个百分点）");
  expect(panel0.textContent).not.toMatch(/\d\s*pp\b/);

  tabs[0].focus();
  fireEvent.keyDown(tabs[0], { key: "ArrowRight" });
  expect(document.activeElement).toBe(tabs[1]);
  expect(tabs[1].getAttribute("aria-selected")).toBe("true");
  const panel1 = screen.getByRole("tabpanel");
  expect(tabs[1].getAttribute("aria-controls")).toBe(panel1.id);
  expect(panel1.getAttribute("aria-labelledby")).toBe(tabs[1].id);

  fireEvent.keyDown(tabs[1], { key: "Home" });
  expect(document.activeElement).toBe(tabs[0]);
  expect(tabs[0].getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(tabs[0], { key: "End" });
  expect(document.activeElement).toBe(tabs[1]);
  expect(tabs[1].getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(tabs[1], { key: "ArrowLeft" });
  expect(document.activeElement).toBe(tabs[0]);
});
