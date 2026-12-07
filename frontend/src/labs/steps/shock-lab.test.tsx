import { afterEach, beforeEach, expect, mock, spyOn, test, type Mock } from "bun:test";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { api } from "../../api";
import { renderToStaticMarkup } from "react-dom/server";
import type { Meta, ObservedIndustryTrendsResponse, Step, TeachingCountriesResponse, TeachingIndustriesResponse } from "../../types";
import { exampleWasChosen, representativeRow, ShockLab, stepTenGapNote, workedNumbers } from "./shock-lab";
import { SHOCK_ARTIFACT_CONTRACT_VERSION } from "./shock/shock-contract";

const step: Step = {
  n: 10, stage: 4, lab: "shock", status: "done", title: "政策冲击", goal: "",
  tasks: ["", "", ""], concept: "", tip: "", deps: [],
  handoff: { input: "", action: "", output: "" },
};

const countryRow = (country: string, mean: number, industries = 44, surplus = mean > 0 ? 5000 : -800) => ({
  // Goods only: 10 of the industries are services, never taxed.
  country, taxed: mean > 0, mean_exposure: mean, max_exposure: mean * 2, industries, goods_industries: industries - 10,
  exposed_industries: mean > 0 ? industries - 10 : 0,
  market_goods_surplus: surplus, wave: mean > 0 ? 1 : 0, start_year: mean > 0 ? 2018 : null,
});
/** The whole-sample overview step 10 leads with; the real counts come from the release (the API), not the page. */
const countriesOverview: TeachingCountriesResponse = {
  version: "step10-tariff-teaching-v8", year: 2020, market: "USA", tariff_rate: 0.25, policy_year: 2018,
  taxed_rule: {
    basis: "first-year goods trade surplus with the market (ICIO sectors A-C)", min_million_usd: 1000, year: 2016,
    scope: "goods industries (ICIO sectors A-C)", rate: 0.25,
    waves: [{ wave: 1, min_million_usd: 10000, start_year_offset: 2 }, { wave: 2, min_million_usd: 1000, start_year_offset: 3 }],
  },
  policy_years: [2018], waves: [{ wave: 1, start_year: 2018, min_million_usd: 1000, countries: 3 }],
  taxed_countries: 3, untaxed_countries: 2, entities: 210,
  countries: [countryRow("CAN", 0.143), countryRow("CRI", 0.0782), countryRow("BRN", 0.0142), countryRow("AUT", 0), countryRow("MEX", 0, 43)],
};
const observedTrendsFixture: ObservedIndustryTrendsResponse = {
  data_kind: "observed_oecd_icio",
  disclaimer: "OECD ICIO 真实观测（2016–2020）：仅作描述性历史参照，非因果估计。",
  country: "CHN",
  scope: "country",
  metric: "export_exposure_usa",
  metric_label: "对美出口依赖度（对美出口 / 行业总出口）",
  unit: "%",
  delta_unit: "pp",
  years: [2016, 2017, 2018, 2019, 2020],
  pre_years: [2016, 2017],
  post_years: [2018, 2019],
  post_window: "pre_covid",
  pre_covid_supported: true,
  covid_year: 2020,
  included_country_count: 1,
  excluded_countries: ["ROW"],
  unavailable_reason: null,
  default_trend_industries: ["C26", "C29"],
  summary: {
    goods_pre: 0.18,
    goods_post: 0.15,
    goods_delta: -0.03,
    goods_pct_change: -0.167,
    services_pre: 0.08,
    services_post: 0.085,
    services_delta: 0.005,
    services_pct_change: 0.0625,
    valid_industries: 2,
    excluded_industries: 0,
    negative_sva_count: 0,
    negative_sva_notes: [],
  },
  industries: [
    {
      industry: "C26",
      group: "goods",
      pre_mean: 0.25,
      post_mean: 0.20,
      delta: -0.05,
      pct_change: -0.2,
      rank_value: -0.05,
      series: [
        { year: 2016, value: 0.25 },
        { year: 2017, value: 0.25 },
        { year: 2018, value: 0.21 },
        { year: 2019, value: 0.19 },
        { year: 2020, value: 0.18 },
      ],
      has_negative_sva: false,
      excluded_reason: null,
    },
    {
      industry: "C29",
      group: "goods",
      pre_mean: 0.14,
      post_mean: 0.12,
      delta: -0.02,
      pct_change: -0.143,
      rank_value: -0.02,
      series: [
        { year: 2016, value: 0.14 },
        { year: 2017, value: 0.14 },
        { year: 2018, value: 0.125 },
        { year: 2019, value: 0.115 },
        { year: 2020, value: 0.11 },
      ],
      has_negative_sva: false,
      excluded_reason: null,
    },
  ],
};

const teachingIndustriesFixture: TeachingIndustriesResponse = {
  version: "step10-tariff-teaching-v13",
  data_kind: "simulated_teaching_v13",
  disclaimer: "课程教学模拟数据（v13），仅用于对照模型机制。",
  generated_data_note: "四项被解释变量由课程生成，不是真实统计。",
  country: null,
  country_wave: null,
  country_taxed: null,
  country_start_year: null,
  industry_scope: "taxed_countries",
  years: [2016, 2017, 2018, 2019, 2020],
  pre_years: [2016, 2017],
  post_years: [2018, 2019, 2020],
  policy_year: 2018,
  policy_years: [2018, 2019],
  excluded_note: "不含美国与 ROW。",
  sample: {
    countries: 5,
    taxed_countries: 3,
    untaxed_countries: 2,
    first_wave_countries: 3,
    second_wave_countries: 0,
    industries: 2,
    goods_industries: 2,
    services_industries: 0,
  },
  outcome_meta: {
    trade: { key: "trade", label: "外国增加值项占比", kind: "share", unit: "%" },
    production: { key: "production", label: "复杂 GVC 占比", kind: "share", unit: "%" },
    length: { key: "length", label: "前向 GVC 段长度", kind: "length", unit: "长度单位" },
    network: { key: "network", label: "网络中心性", kind: "score", unit: "模拟分数单位" },
  },
  summary: {
    trade: { goods_delta_post: -0.01, services_delta_post: 0, goods_minus_services_post: -0.01, goods_delta_last: -0.012, services_delta_last: 0, goods_minus_services_last: -0.012 },
    production: { goods_delta_post: -0.01, services_delta_post: 0, goods_minus_services_post: -0.01, goods_delta_last: -0.012, services_delta_last: 0, goods_minus_services_last: -0.012 },
    length: { goods_delta_post: -0.05, services_delta_post: 0, goods_minus_services_post: -0.05, goods_delta_last: -0.06, services_delta_last: 0, goods_minus_services_last: -0.06 },
    network: { goods_delta_post: -0.02, services_delta_post: 0, goods_minus_services_post: -0.02, goods_delta_last: -0.03, services_delta_last: 0, goods_minus_services_last: -0.03 },
  },
  sector_group_trends: {
    trade: {},
    production: {},
    length: {},
    network: {},
  },
  industries: [
    {
      industry: "C29",
      group: "goods",
      n_countries: 3,
      mean_w: 0.36,
      mean_x_last: 0.09,
      outcomes: {
        trade: { pre_mean: 0.25, post_mean: 0.23, last_value: 0.22, delta_post: -0.02, delta_last: -0.03, series: [] },
        production: { pre_mean: 0.15, post_mean: 0.14, last_value: 0.13, delta_post: -0.01, delta_last: -0.02, series: [] },
        length: { pre_mean: 4.1, post_mean: 4.0, last_value: 3.9, delta_post: -0.1, delta_last: -0.2, series: [] },
        network: { pre_mean: 1.0, post_mean: 0.96, last_value: 0.94, delta_post: -0.04, delta_last: -0.06, series: [] },
      },
    },
    {
      industry: "C26",
      group: "goods",
      n_countries: 3,
      mean_w: 0.28,
      mean_x_last: 0.07,
      outcomes: {
        trade: { pre_mean: 0.30, post_mean: 0.285, last_value: 0.28, delta_post: -0.015, delta_last: -0.02, series: [] },
        production: { pre_mean: 0.18, post_mean: 0.17, last_value: 0.165, delta_post: -0.01, delta_last: -0.015, series: [] },
        length: { pre_mean: 4.3, post_mean: 4.22, last_value: 4.18, delta_post: -0.08, delta_last: -0.12, series: [] },
        network: { pre_mean: 1.1, post_mean: 1.07, last_value: 1.05, delta_post: -0.03, delta_last: -0.05, series: [] },
      },
    },
  ],
};

// Every test that renders the page gets the overview & real-world trends; a test that needs another answer re-mocks them.
let countriesSpy: Mock<typeof api.teachingCountries>;
let trendsSpy: Mock<typeof api.industryTrends>;
let teachingIndustriesSpy: Mock<typeof api.teachingIndustries>;
beforeEach(() => {
  countriesSpy = spyOn(api, "teachingCountries").mockResolvedValue(countriesOverview);
  trendsSpy = spyOn(api, "industryTrends").mockResolvedValue(observedTrendsFixture);
  teachingIndustriesSpy = spyOn(api, "teachingIndustries").mockResolvedValue(teachingIndustriesFixture);
});
afterEach(() => {
  countriesSpy.mockRestore();
  trendsSpy.mockRestore();
  teachingIndustriesSpy.mockRestore();
});

test("step 10 uses the dedicated teaching tariff panel independently of the old shock contract", () => {
  const meta: Meta = {
    years: [2016, 2020], countries: ["CHN", "USA"], sectors: ["C26"],
    dataset: { years: [2016, 2020], artifact_contract_version: SHOCK_ARTIFACT_CONTRACT_VERSION - 1 },
  };
  const html = renderToStaticMarkup(<ShockLab meta={meta} step={step} state={{
    data: undefined, save: () => {}, complete: false, syncing: false,
    syncError: null, syncNow: () => {},
  }} />);
  // One screen: the US tariff first (loading), then X on one example with its selectors, then the controls.
  expect(html).toContain("美国对哪些国家加征关税？");
  expect(html).toContain("正在读取全部国家的关税暴露");
  expect(html.indexOf(">课程模拟情景<")).toBeGreaterThan(-1);
  expect(html.indexOf(">课程模拟情景<")).toBeLessThan(html.indexOf(">关税暴露 X<"));
  expect(html.indexOf(">关税暴露 X<")).toBeLessThan(html.indexOf(">控制变量<"));
  expect(html).toContain("X = 对美出口份额 w × 加征税率 τ");
  expect(html).toContain("回归还控制汇率变动、GDP 对数和贸易开放度");
  expect(html).toContain("例子只用来展示，不改变回归样本");
  expect(html).toContain("例子国家");
  expect(html).toContain("对照国家（可选）");
  expect(html).toContain("不选对照国家");
  expect(html).not.toContain("国家 A");
  expect(html).not.toContain("对比国家 B");
  expect(html).toContain("步骤 11–14 会把回归结果换算到这个例子上");
  expect(html).toContain("正在读取关税数据");
  // The old long lead, the four-step card and the sample paragraph are gone.
  expect(html).not.toContain("默认国家是加拿大和墨西哥");
  expect(html).not.toContain("后面四步用它做什么");
  expect(html).not.toContain("政策事件");
  expect(html).not.toContain("解释变量（X）");
  expect(html).not.toContain("0.25 × 0.20 = 0.05");
  expect(html).not.toContain("不是下方所选国家的实际读数");
});

test("step 10 prefers the configured two-country industry example", () => {
  const meta: Meta = {
    years: [2016, 2017, 2018, 2019, 2020],
    countries: ["AUS", "CAN", "CHN", "CRI", "KOR", "MEX", "USA"],
    sectors: ["C26", "C29"],
  };
  const html = renderToStaticMarkup(<ShockLab meta={meta} step={step} state={{
    data: undefined, save: () => {}, complete: false, syncing: false,
    syncError: null, syncNow: () => {},
  }} />);
  expect(html).toContain('<option value="CAN" selected="">CAN 加拿大</option>');
  expect(html).toContain('<option value="AUS" selected="">AUS 澳大利亚</option>');
  expect(html).toContain('<option value="C29" selected="">C29 汽车及零部件</option>');
});

test("step 10 keeps the saved example when the chosen unit is not in the teaching sample, and only offers sampled industries", async () => {
  const meta: Meta = { years: [2016, 2017, 2018, 2019, 2020], countries: ["CAN", "MEX", "USA"], sectors: ["C29", "T"] };
  const groups = spyOn(api, "teachingGroups").mockResolvedValue({
    version: "step10-tariff-teaching-v5", years: meta.years, policy_year: 2018,
    sample: { rows: 10, entities: 2, countries: 2, industries: 1, taxed_countries: 1, untaxed_countries: 1, first_wave_countries: 1, second_wave_countries: 0 },
    industries: ["C29"],
    outcomes: {} as never, policy_years: [2018], baselines: {} as never, series: {} as never,
  });
  const row = (country: string, year: number) => ({
    country, industry: "C29", year, teaching_export_share_w: 0.5, teaching_tariff_rate_tau: 0, teaching_tariff_exposure: 0,
  });
  // Only CAN has rows: MEX·C29 is not in the sample.
  const series = spyOn(api, "teachingSeries").mockResolvedValue({
    version: "step10-tariff-teaching-v5", disclaimer: "", total: 5, years: meta.years,
    rows: meta.years.map((year) => row("CAN", year)),
  } as never);
  const save = mock(() => {});
  const saved = {
    compared: ["CAN", "MEX"], teaching_industry: "C29",
    teaching_observation: { country: "CAN", industry: "C29", year: 2020, teaching_export_share_w: 0.9, teaching_tariff_rate_tau: 0.25, teaching_tariff_exposure: 0.225, version: "step10-tariff-teaching-v5" },
  };
  render(<ShockLab meta={meta} step={step} state={{ data: saved, save, complete: false, syncing: false, syncError: null, syncNow: () => {} }} />);
  await waitFor(() => expect(document.querySelector(".reg-boundary[role=status]")?.textContent).toContain("不在回归样本里"));
  expect(document.querySelector(".reg-boundary[role=status]")!.textContent).toContain("已记录的例子保持不变");
  expect(document.querySelector(".teaching-x-reason")).toBeNull();
  expect(save).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByRole("option", { name: "T 家庭自用生产" })).toBeNull());
  expect(screen.getByRole("option", { name: "C29 汽车及零部件" })).toBeTruthy();
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("step 10 keeps the saved example when a chosen unit has no row in the representative year", async () => {
  const meta: Meta = { years: [2016, 2017, 2018, 2019, 2020], countries: ["CAN", "MEX", "USA"], sectors: ["C29"] };
  const groups = spyOn(api, "teachingGroups").mockResolvedValue({
    version: "step10-tariff-teaching-v5", years: meta.years, policy_year: 2018,
    sample: { rows: 10, entities: 2, countries: 2, industries: 1, taxed_countries: 1, untaxed_countries: 1, first_wave_countries: 1, second_wave_countries: 0 },
    industries: ["C29"],
    outcomes: {} as never, policy_years: [2018], baselines: {} as never, series: {} as never,
  });
  const row = (country: string, year: number) => ({
    country, industry: "C29", year, teaching_export_share_w: 0.5, teaching_tariff_rate_tau: 0, teaching_tariff_exposure: 0,
  });
  // CAN has rows, but not for 2020, the year the example reads; MEX is complete.
  const series = spyOn(api, "teachingSeries").mockResolvedValue({
    version: "step10-tariff-teaching-v5", disclaimer: "", total: 9, years: meta.years,
    rows: [...meta.years.filter((year) => year < 2020).map((year) => row("CAN", year)), ...meta.years.map((year) => row("MEX", year))],
  } as never);
  const save = mock(() => {});
  const saved = {
    compared: ["CAN", "MEX"], teaching_industry: "C29",
    teaching_observation: { country: "CAN", industry: "C29", year: 2020, teaching_export_share_w: 0.9, teaching_tariff_rate_tau: 0.25, teaching_tariff_exposure: 0.225, version: "step10-tariff-teaching-v5" },
  };
  render(<ShockLab meta={meta} step={step} state={{ data: saved, save, complete: false, syncing: false, syncError: null, syncNow: () => {} }} />);
  await waitFor(() => expect(document.querySelector(".reg-boundary[role=status]")?.textContent).toContain("CAN 加拿大 · C29 汽车及零部件 不在回归样本里"));
  expect(save).not.toHaveBeenCalled();
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("step 10 can follow a single taxed country and records it alone", async () => {
  const meta: Meta = { years: [2016, 2017, 2018, 2019, 2020], countries: ["CAN", "MEX", "USA"], sectors: ["C29"] };
  const groups = spyOn(api, "teachingGroups").mockResolvedValue({
    version: "step10-tariff-teaching-v5", years: meta.years, policy_year: 2018,
    sample: { rows: 10, entities: 2, countries: 2, industries: 1, taxed_countries: 1, untaxed_countries: 1, first_wave_countries: 1, second_wave_countries: 0 },
    industries: ["C29"],
    outcomes: {} as never, policy_years: [2018], baselines: {} as never, series: {} as never,
  });
  const series = spyOn(api, "teachingSeries").mockResolvedValue({
    version: "step10-tariff-teaching-v5", disclaimer: "", total: 5, years: meta.years,
    rows: meta.years.map((year) => ({
      country: "CAN", industry: "C29", year, teaching_export_share_w: 0.9,
      teaching_tariff_rate_tau: year >= 2018 ? 0.25 : 0, teaching_tariff_exposure: year >= 2018 ? 0.225 : 0,
    })),
  } as never);
  const save = mock(() => {});
  render(<ShockLab meta={meta} step={step} state={{ data: { compared: ["CAN"], teaching_industry: "C29" }, save, complete: false, syncing: false, syncError: null, syncNow: () => {} }} />);
  await waitFor(() => expect(screen.getByText("再选一个未被加税的对照国家（如澳大利亚），就能看到两国 X 的差距。")).toBeTruthy());
  expect(series).toHaveBeenCalledWith(["CAN"], "C29");
  expect((screen.getByRole("combobox", { name: "对照国家（可选）" }) as HTMLSelectElement).value).toBe("");
  expect(document.querySelectorAll(".teaching-example-summary li")).toHaveLength(1);
  // The example's own X = w × τ is its summary line.
  expect(document.querySelector(".teaching-example-summary li")!.textContent).toBe(
    "CAN 加拿大 · C29 汽车及零部件被加税：2020 年 X = 90.00% × 25% = 22.50 个百分点",
  );
  // X jumps in one year: a step line whose jump and the policy marker both sit on 2018, read in percentage points.
  await waitFor(() => expect(document.querySelector('[data-mark-year="2018"]')).not.toBeNull());
  const svg = document.querySelector('[data-mark-year="2018"]')!.closest("svg")!;
  const marker = Number(svg.querySelector('[data-mark-year="2018"] line')!.getAttribute("x1"));
  const steps = [...svg.querySelectorAll('polyline[data-series="CAN"]')];
  expect(steps.length).toBe(4);
  // The 2017→2018 segment rises at its end, at the 2018 position where the marker line is.
  const jump = steps[1].getAttribute("points")!.split(" ").map((point) => point.split(",").map(Number));
  expect(jump[1][0]).toBe(marker);
  expect(jump[2][0]).toBe(marker);
  expect(jump[2][1]).toBeLessThan(jump[1][1]);
  // The "2018 年第一批加税" label (named as on the exchange-rate chart) sits left of the marker, in the empty pre-tariff corner, clear of the jump.
  const markLabel = svg.querySelector('[data-mark-year="2018"] text')!;
  expect(markLabel.textContent).toBe("2018 年第一批加税");
  expect(markLabel.getAttribute("text-anchor")).toBe("end");
  expect(Number(markLabel.getAttribute("x"))).toBeLessThan(marker - 8);
  // Halfway up, not at the top where the jump to the top of the axis met it.
  expect(Number(markLabel.getAttribute("y"))).toBeGreaterThan(100);
  // One short note at the top says the tariff scenario and the four Y are generated by the course.
  expect(document.querySelector(".teaching-data-note")?.textContent).toContain("都由课程生成");
  expect(document.querySelector(".teaching-data-note")?.textContent).toContain("不是真实政策效应或官方统计");
  expect(document.body.textContent).toContain("关税暴露 X · 个百分点");
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect((save.mock.calls[0] as unknown[])[0]).toMatchObject({ compared: ["CAN"], teaching_country: "CAN", teaching_year: 2020 });
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});


test("the step 10 gap note matches whether the two countries were taxed", () => {
  expect(stepTenGapNote([true, false])).toContain("两国差距的大小等于美国加税后被加税国家的 X");
  expect(stepTenGapNote([true, true])).toContain("差距来自对美出口份额 w 的不同");
  // Two waves: the gap before the later wave starts is the earlier wave's X.
  expect(stepTenGapNote([true, true], [true, true], [], [2018, 2019])).toBe("两国加税年份不同（2018 年、2019 年起）：2019 年以前的差距来自加税早晚，之后来自对美出口份额 w 的不同；缺少未被加税的对照");
  expect(stepTenGapNote([true, true], [true, true], [], [2018, 2018])).toContain("两国都被加税（税率相同）");
  expect(stepTenGapNote([false, false])).toContain("没有差距");
  // The untaxed country as the example (gap negative) reads the same: the size of the gap, not its sign.
  expect(stepTenGapNote([false, true])).toBe(stepTenGapNote([true, false]));
  expect(stepTenGapNote([true])).toBeUndefined();
});

const tenYears = [2016, 2017, 2018, 2019, 2020];
/** The example's summary lines in the trend section, one per country: its own "X = w% × τ = …". */
const summaryLines = () => [...document.querySelectorAll(".teaching-example-summary li")].map((li) => li.textContent!);
// The example's year table (the 75-country table under the ranking is bounded and scrolls too).
const YEAR_TABLE_ROWS = '[aria-label="所选例子的逐年变量表"] tbody tr';
const tenGroups = () => spyOn(api, "teachingGroups").mockResolvedValue({
  version: "step10-tariff-teaching-v5", years: tenYears, policy_year: 2018,
  sample: { rows: 10, entities: 2, countries: 2, industries: 1, taxed_countries: 1, untaxed_countries: 1, first_wave_countries: 1, second_wave_countries: 0 },
  industries: ["B05_06", "C26", "C29", "C30", "O"],
  outcomes: {} as never, policy_years: [2018], baselines: {} as never, series: {} as never,
});
/** Five years of one country×industry: τ from 2018 when taxed, X = w × τ. */
const tenRows = (country: string, industry: string, w: number, taxed: boolean) => tenYears.map((year) => {
  const tau = taxed && year >= 2018 ? 0.25 : 0;
  const lastTau = taxed && year >= 2019 ? 0.25 : 0;
  return {
    country, industry, year, teaching_export_share_w: w, teaching_tariff_rate_tau: tau, teaching_tariff_exposure: w * tau,
    teaching_tariff_exposure_lag1: w * lastTau, teaching_exchange_rate_change: 0,
  };
});
const tenSeries = (rows: (countries: string[], industry: string) => ReturnType<typeof tenRows>) =>
  spyOn(api, "teachingSeries").mockImplementation(async (countries: string[], industry: string) => ({
    version: "step10-tariff-teaching-v5", disclaimer: "", total: 0, years: tenYears, rows: rows(countries, industry),
  }) as never);
const tenState = (data: Record<string, unknown> | undefined, save = mock(() => {}), materialLocked = false) =>
  ({ data, save, complete: false, syncing: false, syncError: null, syncNow: () => {}, materialLocked });
/** The 本步报告材料 card and its three lines: the state chip, the one-sentence summary and how the record is made. */
const materialCard = () => screen.getByRole("region", { name: "本步报告材料" });
const materialChip = () => materialCard().querySelector(".material-chip")!.textContent;
const materialSummary = () => materialCard().querySelector(".material-card-summary")!.textContent;
const materialHow = () => materialCard().querySelector(".material-card-how")?.textContent ?? "";

test("the worked example prefers the exposed row: taxed with X > 0 before a taxed w = 0 one", () => {
  const rows = [...tenRows("CHE", "B05_06", 0, true), ...tenRows("CAN", "B05_06", 0.93, true)];
  expect(representativeRow(rows, ["CHE", "CAN"], 2020)?.country).toBe("CAN");
  // Without an exposed row the taxed one comes first, then the first chosen.
  expect(representativeRow([...tenRows("MEX", "C29", 0.8, false), ...tenRows("CHE", "C29", 0, true)], ["MEX", "CHE"], 2020)?.country).toBe("CHE");
  expect(representativeRow(tenRows("MEX", "C29", 0.8, false), ["MEX"], 2020)?.country).toBe("MEX");
});

test("only an example the student picked counts as chosen", () => {
  expect(exampleWasChosen(undefined)).toBe(false);
  expect(exampleWasChosen({ teaching_example_chosen: true })).toBe(true);
  expect(exampleWasChosen({ teaching_example_chosen: false })).toBe(false);
});

test("a fresh step 10 always opens on C29 (the autos example), whatever step 9 looked at; a saved choice wins", async () => {
  const meta: Meta = { years: tenYears, countries: ["AUS", "CAN", "USA"], sectors: ["C26", "C29"] };
  const groups = tenGroups();
  const series = tenSeries((countries, industry) => countries.flatMap((country) => tenRows(country, industry, 0.5, country === "CAN")));
  const save = mock(() => {});
  // Nothing saved yet: CAN vs AUS in C29, as the lead text says.
  render(<ShockLab meta={meta} step={step} state={tenState(undefined, save)} />);
  await waitFor(() => expect(series).toHaveBeenCalledWith(["CAN", "AUS"], "C29"));
  expect((screen.getByRole("combobox", { name: "行业" }) as HTMLSelectElement).value).toBe("C29");
  expect(series).not.toHaveBeenCalledWith(expect.anything(), "C26");
  const lead = document.querySelector(".teaching-example-lead")!.textContent!;
  expect(lead).toContain("未被加税的澳大利亚");
  expect(lead).toContain("行业为汽车及零部件");
  expect(lead).not.toContain("步骤 9");
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect((save.mock.calls.at(-1) as unknown[])[0]).toMatchObject({ teaching_industry: "C29", teaching_example_chosen: false });
  cleanup();
  // A saved step 10 choice keeps leading.
  const kept = mock(() => {});
  const saved = {
    compared: ["CAN", "AUS"], teaching_industry: "C26", teaching_example_chosen: true,
    material_label: "例子：CAN 加拿大（被加税） 对 AUS 澳大利亚 · C26 计算机电子光学",
    teaching_observation: { country: "CAN", industry: "C26", year: 2020, teaching_export_share_w: 0.5, teaching_tariff_rate_tau: 0.25, teaching_tariff_exposure: 0.125, version: "step10-tariff-teaching-v5" },
  };
  render(<ShockLab meta={meta} step={step} state={tenState(saved, kept)} />);
  await waitFor(() => expect(document.querySelector(".teaching-example-summary")).not.toBeNull());
  expect((screen.getByRole("combobox", { name: "行业" }) as HTMLSelectElement).value).toBe("C26");
  expect(kept).not.toHaveBeenCalled();
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("both taxed, one with w = 0: each line works its own X, the exposed country is recorded, and nobody is told to switch", async () => {
  const meta: Meta = { years: tenYears, countries: ["CAN", "CHE", "MEX"], sectors: ["B05_06"] };
  const groups = tenGroups();
  const series = tenSeries((countries, industry) => countries.flatMap((country) => tenRows(country, industry, country === "CAN" ? 0.93 : 0, true)));
  const save = mock(() => {});
  render(<ShockLab meta={meta} step={step} state={tenState({ compared: ["CHE", "CAN"], teaching_industry: "B05_06", teaching_example_chosen: true }, save)} />);
  await waitFor(() => expect(document.querySelector(".teaching-example-summary")).not.toBeNull());
  const [che, can] = summaryLines();
  expect(che).toStartWith("CHE 瑞士 · B05_06");
  expect(che).toContain("被加税：2020 年 X = 0% × 25% = 0 个百分点（不向美国出口：w = 0，所以 X = 0）");
  expect(can).toStartWith("CAN 加拿大 · B05_06");
  expect(can).toContain("被加税：2020 年 X = 93.00% × 25% = 23.25 个百分点");
  // The old example-driven card and its tail sentence are gone.
  expect(document.body.textContent).not.toContain("税率相同时");
  const hint = document.querySelector(".teaching-example-hint")!.textContent!;
  expect(hint).toBe("CHE 瑞士 被加税，但这个行业 2016 年不向美国出口（w = 0），X 一直为 0。");
  expect(hint).not.toContain("换一个行业或国家");
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect((save.mock.calls.at(-1) as unknown[])[0]).toMatchObject({ teaching_country: "CAN" });
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("one taxed and one untaxed: a tiny w keeps significant digits in its X = w × τ line; the untaxed one reads τ = 0%", async () => {
  const meta: Meta = { years: tenYears, countries: ["BRN", "CAN", "MEX"], sectors: ["C30"] };
  const groups = tenGroups();
  const series = tenSeries((countries, industry) => countries.flatMap((country) => tenRows(country, industry, country === "BRN" ? 0.000033 : 0.4, country === "BRN")));
  render(<ShockLab meta={meta} step={step} state={tenState({ compared: ["BRN", "MEX"], teaching_industry: "C30", teaching_example_chosen: true })} />);
  await waitFor(() => expect(document.querySelector(".teaching-example-summary")).not.toBeNull());
  const [brn, mex] = summaryLines();
  expect(brn).toContain("被加税：2020 年 X = 0.0033% × 25% = 0.00083 个百分点");
  expect(mex).toContain("未被加税：2020 年 X = 40.00% × 0% = 0 个百分点");
  expect(document.body.textContent).not.toContain("税率相同时");
  expect(document.body.textContent).not.toContain("不到");
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("the card says conversions will be close to 0 only when every country of the recorded example has a tiny X", async () => {
  const meta: Meta = { years: tenYears, countries: ["BRA", "CAN", "IDN"], sectors: ["B07_08"] };
  const groups = tenGroups();
  const series = tenSeries((countries, industry) => countries.flatMap((country) => tenRows(country, industry, country === "IDN" ? 0.00006 : 0.5, true)));
  // Recorded and submitted: IDN (X ≈ 0.0015 points, the representative row) with CAN (X = 12.5 points).
  const observation = { country: "IDN", industry: "B07_08", year: 2020, teaching_export_share_w: 0.00006, teaching_tariff_rate_tau: 0.25, teaching_tariff_exposure: 0.000015, version: "step10-tariff-teaching-v5" };
  const extra = () => materialCard().querySelector(".material-card-extra")?.textContent ?? "";
  render(<ShockLab meta={meta} step={step} state={tenState({ compared: ["IDN", "CAN"], teaching_industry: "B07_08", teaching_example_chosen: true, teaching_observation: observation }, mock(() => {}), true)} />);
  await waitFor(() => expect(document.querySelector(".teaching-example-summary")).not.toBeNull());
  // CAN's conversion is far from 0: no "close to 0" note for the example.
  expect(extra()).not.toContain("极小");
  // Browsing BRA after submission: the record (IDN with CAN) is unchanged, and the page does not guess about it.
  fireEvent.change(screen.getByRole("combobox", { name: "例子国家" }), { target: { value: "BRA" } });
  await waitFor(() => expect(summaryLines()[0]).toContain("BRA"));
  expect(extra()).not.toContain("极小");
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("the USA is named as the imposing country, never as an unaffected one", async () => {
  const meta: Meta = { years: tenYears, countries: ["CAN", "MEX", "USA"], sectors: ["C29"] };
  const groups = tenGroups();
  // After the sample change the USA has no rows in the teaching data.
  const series = tenSeries((countries, industry) => countries.filter((country) => country !== "USA").flatMap((country) => tenRows(country, industry, 0.5, true)));
  render(<ShockLab meta={meta} step={step} state={tenState({ compared: ["USA", "CAN"], teaching_industry: "C29", teaching_example_chosen: true })} />);
  await waitFor(() => expect(screen.getByText(/不能作为例子/)).toBeTruthy());
  expect(document.body.textContent).toContain("美国是加征关税的一方，按设计不在回归样本中，X 记为 0 只是定义");
  // A saved USA stays selectable where it is (so the page can say why), but is not offered as a new choice.
  const usa = (name: string) => [...screen.getByRole("combobox", { name }).querySelectorAll("option")].find((option) => option.value === "USA");
  expect(usa("例子国家")!.disabled).toBe(false);
  expect(usa("例子国家")!.textContent).toContain("加征方，不能作例子");
  expect(usa("对照国家（可选）")).toBeUndefined();
  expect(document.body.textContent).not.toMatch(/没受加税影响|首年（2016 年）缺少必要数据/);
  groups.mockRestore();
  series.mockRestore();
  cleanup();
  expect(stepTenGapNote([false, true], [false, true], [true, false])).toContain("美国的 X 记为 0 只是定义");
});

test("the recorded example is named on the page and follows the selection before submission", async () => {
  const meta: Meta = { years: tenYears, countries: ["CAN", "MEX", "USA"], sectors: ["C26", "C29"] };
  const groups = tenGroups();
  const series = tenSeries((countries, industry) => countries.flatMap((country) => tenRows(country, industry, 0.5, country === "CAN")));
  function Harness() {
    const [data, setData] = useState<Record<string, unknown> | undefined>(undefined);
    return <ShockLab meta={meta} step={step} state={tenState(data, mock((patch: Record<string, unknown>) => setData((value) => ({ ...value, ...patch }))) as never)} />;
  }
  render(<Harness />);
  // Nothing recorded yet: the card says so and that the record follows the choice by itself.
  expect(materialCard().className).toContain("material-card--missing");
  expect(materialChip()).toBe("尚未记录");
  expect(materialSummary()).toBe("尚未记录：关税数据加载后自动记录当前例子。");
  expect(materialHow()).toBe("随你的选择自动记录，无需另外保存。");
  expect(materialCard().querySelector(".material-card-action")).toBeNull();
  // The tariff data arrive: the example is recorded with the one-sentence label step 15 shows again.
  await waitFor(() => expect(materialSummary()).toBe("例子：CAN 加拿大（被加税） 对 MEX 墨西哥（未被加税） · C29 汽车及零部件"));
  expect(materialCard().className).toContain("material-card--recorded");
  expect(materialChip()).toBe("已记录");
  expect(materialHow()).toBe("当前例子就是已记录的材料；换国家或行业后自动更新。");
  expect(materialCard().querySelector(".material-card-action")).toBeNull();
  fireEvent.change(screen.getByRole("combobox", { name: "行业" }), { target: { value: "C26" } });
  await waitFor(() => expect(materialSummary()).toBe("例子：CAN 加拿大（被加税） 对 MEX 墨西哥（未被加税） · C26 计算机电子光学"));
  expect(materialHow()).toBe("当前例子就是已记录的材料；换国家或行业后自动更新。");
  // The card is the step's one material element; the old strip is gone.
  expect(materialCard().id).toBe("step-material-action");
  expect(document.querySelector(".teaching-example-record")).toBeNull();
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("after submission, switching the example asks first, then confirms and keeps focus", async () => {
  const meta: Meta = { years: tenYears, countries: ["CAN", "MEX", "USA"], sectors: ["C26", "C29"] };
  const groups = tenGroups();
  const series = tenSeries((countries, industry) => countries.flatMap((country) => tenRows(country, industry, 0.5, country === "CAN")));
  const submitted = {
    compared: ["CAN", "MEX"], teaching_industry: "C29", teaching_example_chosen: true,
    material_label: "例子：CAN 加拿大（被加税） 对 MEX 墨西哥（未被加税） · C29 汽车及零部件",
    teaching_observation: { country: "CAN", industry: "C29", year: 2020, teaching_export_share_w: 0.5, teaching_tariff_rate_tau: 0.25, teaching_tariff_exposure: 0.125, version: "step10-tariff-teaching-v5" },
  };
  const save = mock(() => {});
  function Harness() {
    const [data, setData] = useState<Record<string, unknown>>(submitted);
    const record = (patch: Record<string, unknown>) => { save(); setData((value) => ({ ...value, ...patch })); };
    return <ShockLab meta={meta} step={step} state={tenState(data, mock(record) as never, true)} />;
  }
  try {
    render(<Harness />);
    // The card names the recorded example and says the report is handed in.
    expect(materialChip()).toBe("已记录");
    await waitFor(() => expect(materialSummary()).toBe("例子：CAN 加拿大（被加税） 对 MEX 墨西哥（未被加税） · C29 汽车及零部件"));
    await waitFor(() => expect(materialHow()).toBe("当前例子就是已记录的材料。 报告已提交：浏览不再自动改动报告材料。"));
    expect(materialCard().querySelector(".material-card-action")).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "行业" }), { target: { value: "C26" } });
    const button = await screen.findByRole("button", { name: "改用当前例子作为报告材料（之后需在步骤 15 更新报告）" });
    expect(button.closest(".material-card")).toBe(materialCard());
    expect(materialCard().querySelectorAll("button.material-card-action")).toHaveLength(1);
    // Browsing after submission does not record: the card still names the submitted example and asks first.
    expect(materialSummary()).toBe("例子：CAN 加拿大（被加税） 对 MEX 墨西哥（未被加税） · C29 汽车及零部件");
    expect(materialHow()).toBe("已记录的是另一个例子；换回或点下面的按钮即改为当前例子。 报告已提交：浏览不再自动改动报告材料。");
    expect(save).not.toHaveBeenCalled();
    button.focus();
    act(() => { fireEvent.click(button); });
    await waitFor(() => expect(materialSummary()).toBe("例子：CAN 加拿大（被加税） 对 MEX 墨西哥（未被加税） · C26 计算机电子光学"));
    expect(save).toHaveBeenCalledTimes(1);
    expect(materialHow()).toBe("当前例子就是已记录的材料。 报告已提交：浏览不再自动改动报告材料。请到步骤 15 更新报告并重新提交给老师。");
    expect(screen.queryByRole("button", { name: /改用当前例子/ })).toBeNull();
    // Focus moves to the card itself (the step's material element) when the button it was on disappears.
    expect(materialCard().id).toBe("step-material-action");
    expect(materialCard().tabIndex).toBe(-1);
    await waitFor(() => expect(document.activeElement).toBe(materialCard()));
  } finally {
    // A failure here must not leave its page and mocks to the tests after it.
    groups.mockRestore();
    series.mockRestore();
    cleanup();
  }
});

test("an exact zero X reads 0 next to a tiny one, not 0.00", async () => {
  const meta: Meta = { years: tenYears, countries: ["KHM", "MEX"], sectors: ["B07_08"] };
  const groups = tenGroups();
  const series = tenSeries((countries, industry) => countries.flatMap((country) => tenRows(country, industry, country === "KHM" ? 0.000033 : 0.4, country === "KHM")));
  render(<ShockLab meta={meta} step={step} state={tenState({ compared: ["KHM", "MEX"], teaching_industry: "B07_08", teaching_example_chosen: true })} />);
  await waitFor(() => expect(document.querySelector(".teaching-example-summary")).not.toBeNull());
  const [khm, mex] = summaryLines();
  expect(khm).toContain("2020 年 X = 0.0033% × 25% = 0.00083 个百分点");
  expect(mex).toContain("2020 年 X = 40.00% × 0% = 0 个百分点");
  expect(mex).not.toContain("= 0.00 个百分点");
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("teaching data v10: the policy line and the rate tile name the two waves, with each wave's start", async () => {
  const waveOf = { CAN: 1, CRI: 2, BRN: 2 } as Record<string, number>;
  countriesSpy.mockResolvedValue({
    ...countriesOverview,
    version: "step10-tariff-teaching-v10",
    policy_years: [2018, 2019],
    waves: [
      { wave: 1, start_year: 2018, min_million_usd: 10000, countries: 1 },
      { wave: 2, start_year: 2019, min_million_usd: 1000, countries: 2 },
    ],
    countries: countriesOverview.countries.map((row) => ({
      ...row, wave: waveOf[row.country] ?? 0, start_year: { 1: 2018, 2: 2019 }[waveOf[row.country] ?? 0] ?? null,
    })),
  });
  const meta: Meta = { years: tenYears, countries: ["CAN", "MEX", "USA"], sectors: ["C29"] };
  tenGroups();
  tenSeries((countries, industry) => countries.flatMap((country) => tenRows(country, industry, 0.5, country === "CAN")));
  render(<ShockLab meta={meta} step={step} state={tenState(undefined)} />);
  await waitFor(() => expect(document.querySelector(".teaching-tiles")).not.toBeNull());
  expect(document.querySelector(".teaching-scenario")!.textContent).toBe(
    "名单和批次由 ICIO 数据按 2016 年对美货物顺差确定，不是随机抽取。货物按 ICIO 行业代码 A–C 划分（采矿支持服务 B09 属采矿业，也加税）；电力、建筑和其余服务业不加税。美国是加税方，不在回归样本中。",
  );
  // One tile a wave, with its start and its surplus band, then the untaxed and the rate.
  expect([...document.querySelectorAll(".teaching-tiles li")].map((tile) => tile.textContent)).toEqual([
    "1 国第一批被加税，2018 年起（对美货物顺差 ≥ 100 亿美元）",
    "2 国第二批被加税，2019 年起（顺差 10–100 亿美元）",
    "2 国未被加税，X 始终为 0",
    "25%只对货物（农业、采矿业、制造业）征收，加税前为 0",
  ]);
  expect(document.querySelectorAll(".teaching-tiles li.taxed.wave-1, .teaching-tiles li.taxed.wave-2")).toHaveLength(2);
  cleanup();
});

test("step 10 reads top to bottom: the tariff, X on one example, the controls, then every taxed country's X", async () => {
  const meta: Meta = { years: tenYears, countries: ["CAN", "MEX", "USA"], sectors: ["C29"] };
  const groups = tenGroups();
  const series = tenSeries((countries, industry) => countries.flatMap((country) => tenRows(country, industry, 0.5, country === "CAN")));
  render(<ShockLab meta={meta} step={step} state={tenState(undefined)} />);
  await waitFor(() => expect(document.querySelector(".teaching-tiles")).not.toBeNull());
  await waitFor(() => expect(document.querySelector(".country-exposure")).not.toBeNull());
  const cards = [...document.querySelectorAll(".shock-workbench > section")];
  expect(cards.map((card) => card.querySelector(".reg-section-step")!.textContent)).toEqual(["课程模拟情景", "关税暴露 X", "控制变量", "各国的关税暴露", "真实世界对照"]);
  expect(cards.map((card) => card.querySelector("h3")!.textContent)).toEqual([
    "美国对哪些国家加征关税？", "X = 对美出口份额 w × 加征税率 τ", "回归还控制汇率变动、GDP 对数和贸易开放度", "3 个被加税国家的 X（从高到低）", "实际关税变化后，各行业真实走势怎样？",
  ]);
  // Card 1: three tiles (the imposer is in the sentence, not a tile), then one sentence on how the list was made.
  const [tariff, variables, controls, ranking, realWorld] = cards;
  const tiles = [...tariff.querySelectorAll(".teaching-tiles li")].map((tile) => tile.textContent);
  expect(tiles).toEqual(["3 国被加税，2018 年起（对美货物顺差 ≥ 10 亿美元）", "2 国未被加税，X 始终为 0", "25%只对货物（农业、采矿业、制造业）征收，加税前为 0"]);
  expect(tariff.querySelector(".teaching-tiles li.imposer")).toBeNull();
  expect(tariff.querySelector(".teaching-scenario")!.textContent).toBe(
    "名单由 ICIO 数据按 2016 年对美货物顺差确定，不是随机抽取。货物按 ICIO 行业代码 A–C 划分（采矿支持服务 B09 属采矿业，也加税）；电力、建筑和其余服务业不加税。美国是加税方，不在回归样本中。",
  );
  expect(tariff.querySelector(".teaching-tiles")!.compareDocumentPosition(tariff.querySelector(".teaching-scenario")!)
    & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  // Card 2: w, τ and L1.X, each with its source, then "举个例子" and the example's selects, and its material card.
  expect([...variables.querySelectorAll(".teaching-definitions dt")].map((term) => term.textContent)).toEqual(["w", "τ", "L1.X"]);
  expect([...variables.querySelectorAll(".teaching-definitions .source-tag")].map((tag) => tag.textContent)).toEqual(["ICIO 数据", "课程设定"]);
  expect(variables.querySelector(".teaching-subhead")!.textContent).toBe("举个例子");
  expect(variables.querySelector(".teaching-definitions")!.compareDocumentPosition(variables.querySelector(".controls")!)
    & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(variables.querySelector(".teaching-variables")).toBeNull();
  expect(variables.querySelector(".teaching-year-details > summary")!.textContent).toBe("逐年表：每年的 w、τ、X、L1.X");
  expect(variables.querySelector(".material-card-extra")!.textContent).toBe("步骤 11–14 会把回归结果换算到这个例子上；例子只用来展示，不改变回归样本。");
  // Card 3: the default controls, their definitions and sources folded.
  expect(controls.querySelector(".teaching-variable-details > summary")!.textContent).toBe("各控制变量的定义与来源");
  expect([...controls.querySelectorAll(".teaching-variables dt")].map((term) => term.textContent)).toEqual(["汇率变动", "GDP 对数与贸易开放度", "可选控制"]);
  expect([...controls.querySelectorAll(".source-tag")].map((tag) => tag.textContent)).toEqual(["课程生成", "课程生成", "课程生成", "按 ICIO 计算"]);
  // Card 4: one line, the chart, and the sample in a muted note.
  const lines = [...ranking.querySelectorAll(".teaching-one-line")].map((line) => line.textContent);
  expect(lines).toEqual(["每条是一个国家 2020 年货物行业的平均 X；先画 X 最高的 15 个，可在图下展开全部。"]);
  expect(ranking.querySelector(".teaching-table-note")!.textContent).toBe("回归样本：5 国的 210 个国家×行业 × 5 年 = 10 条记录，货物和非货物行业都在内。");
  // The rule is said once, in the tiles; the interactive ranking notes click-to-select without adding [data-highlight].
  expect(document.querySelector(".country-exposure-rule")).toBeNull();
  expect(document.querySelector(".country-exposure-note")!.textContent).toContain("悬停或用方向键查看每个国家的 X 与对美货物顺差");
  expect(document.querySelectorAll("[data-highlight]")).toHaveLength(0);
  // Card 1 keeps its single generated-data note; Card 5 shows the OECD real-world disclaimer separately.
  expect(tariff.querySelectorAll(".teaching-data-note")).toHaveLength(1);
  expect(realWorld.querySelector(".teaching-data-note")!.textContent).toContain("OECD ICIO 真实观测");
  expect(document.querySelector(".teaching-x-card")).toBeNull();
  expect(document.body.textContent).not.toContain("后面四步用它做什么");
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("the ranking chart keeps the same ranked bars and widths whatever example is chosen: untaxed, the imposer or outside the sample", async () => {
  const meta: Meta = { years: tenYears, countries: ["CAN", "CHN", "MEX", "USA"], sectors: ["C29", "O"] };
  const groups = tenGroups();
  // MEX is untaxed; the USA has no rows; nobody has rows in O.
  const series = tenSeries((countries, industry) => countries
    .filter((country) => country !== "USA" && industry !== "O")
    .flatMap((country) => tenRows(country, industry, 0.8, country === "CAN")));
  render(<ShockLab meta={meta} step={step} state={tenState(undefined)} />);
  await waitFor(() => expect(document.querySelector(".teaching-example-summary")).not.toBeNull());
  await waitFor(() => expect(document.querySelector(".country-exposure")).not.toBeNull());
  const barSnapshot = () =>
    [...document.querySelectorAll(".country-exposure g.country-exposure-bar")].map((bar) => ({
      country: bar.getAttribute("data-country"),
      width: bar.querySelectorAll("rect")[1].getAttribute("width"),
      fill: bar.querySelectorAll("rect")[1].getAttribute("fill"),
    }));
  const shownBars = barSnapshot();
  const unchanged = () => {
    expect(barSnapshot()).toEqual(shownBars);
    expect(document.querySelectorAll("[data-highlight]")).toHaveLength(0);
  };
  fireEvent.change(screen.getByRole("combobox", { name: "例子国家" }), { target: { value: "MEX" } });
  await waitFor(() => expect(summaryLines()[0]).toStartWith("MEX 墨西哥"));
  unchanged();
  fireEvent.change(screen.getByRole("combobox", { name: "例子国家" }), { target: { value: "USA" } });
  await waitFor(() => expect(screen.getByText(/不能作为例子/)).toBeTruthy());
  unchanged();
  fireEvent.change(screen.getByRole("combobox", { name: "例子国家" }), { target: { value: "CHN" } });
  fireEvent.change(screen.getByRole("combobox", { name: "行业" }), { target: { value: "O" } });
  await waitFor(() => expect(document.querySelector(".reg-boundary")?.textContent).toContain("不在回归样本里"));
  unchanged();
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("the year-by-year table shows w, τ, X and last year's X; the controls card draws the exchange-rate change in percent", async () => {
  const meta: Meta = { years: tenYears, countries: ["CAN", "CRI"], sectors: ["C29"] };
  const groups = tenGroups();
  // L1.X is X a year later; the first wave's currency falls from 2018 (stored in percent).
  const series = tenSeries((countries, industry) => countries.flatMap((country) => tenRows(country, industry, 0.5, country === "CAN").map((row, index, all) => ({
    ...row,
    teaching_tariff_exposure_lag1: index ? all[index - 1].teaching_tariff_exposure : 0,
    teaching_exchange_rate_change: country === "CAN" && row.year >= 2018 ? -6.4 : 0.3,
  }))));
  render(<ShockLab meta={meta} step={step} state={tenState({ compared: ["CAN", "CRI"], teaching_industry: "C29", teaching_example_chosen: true })} />);
  await waitFor(() => expect(document.querySelectorAll(".teaching-year-table tbody tr").length).toBe(10));
  expect([...document.querySelectorAll(".teaching-year-table thead th")].map((cell) => cell.textContent)).toEqual([
    "国家", "年份", "对美出口份额 w", "加征税率 τ", "关税暴露 X = w × τ", "上一年的 X（L1.X）",
  ]);
  const canRows = [...document.querySelectorAll(".teaching-year-table tbody tr")].slice(0, 5).map((tr) => [...tr.children].map((cell) => cell.textContent));
  // A zero L1.X reads like a zero X ("0 个百分点", not "0.00").
  expect(canRows[2]).toEqual(["CAN 加拿大", "2018", "50.00%", "25%", "50.00% × 25% = 12.50 个百分点", "0 个百分点"]);
  expect(canRows[3][5]).toBe("12.50 个百分点");
  // X's chart sits with the example and marks the tariff; the exchange-rate chart is in the controls card.
  const [, example, controls] = [...document.querySelectorAll(".shock-workbench > section")];
  expect(example.querySelectorAll("[data-mark-year]")).toHaveLength(1);
  expect(example.textContent).toContain("关税暴露 X · 两国同一刻度");
  expect(example.textContent).not.toContain("汇率变动率（本币兑美元");
  expect(controls.querySelector(".teaching-one-line")!.textContent).toContain("下图是例子国家每年的汇率变动。");
  const rateChart = controls.querySelector("svg")!;
  expect(rateChart).not.toBeNull();
  // CAN is in the first wave: the rate chart marks its 2018 start, and has no cards of its own.
  expect([...controls.querySelectorAll("[data-mark-year]")].map((mark) => mark.getAttribute("data-mark-year"))).toEqual(["2018"]);
  expect(controls.querySelectorAll(".comparison-summary")).toHaveLength(0);
  // A rate of change in percent, as the step 11–14 form and the report define the control (the release contract).
  expect(controls.textContent).toContain("汇率变动率（本币兑美元，负为贬值） · %");
  expect(controls.textContent).not.toContain("个百分点");
  // Read as the percent it is (-7.5%), not multiplied once more (-750%).
  expect(controls.textContent).not.toMatch(/-[1-9]\d{2,}%/);
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("the whole-sample overview shows a loading line, then an error with a retry that refetches", async () => {
  const meta: Meta = { years: tenYears, countries: ["CAN", "MEX", "USA"], sectors: ["C29"] };
  const groups = tenGroups();
  const series = tenSeries((countries, industry) => countries.flatMap((country) => tenRows(country, industry, 0.5, country === "CAN")));
  countriesSpy.mockRejectedValueOnce(new Error("boom"));
  render(<ShockLab meta={meta} step={step} state={tenState(undefined)} />);
  expect(screen.getByText("正在读取全部国家的关税暴露…")).toBeTruthy();
  await waitFor(() => expect(screen.getByText(/全部国家的关税暴露读取失败/)).toBeTruthy());
  // The followed example still works while the overview is missing; there is no ranking without it.
  await waitFor(() => expect(document.querySelector(".teaching-example-summary")).not.toBeNull());
  expect(document.querySelector(".country-exposure")).toBeNull();
  const alert = screen.getByText(/全部国家的关税暴露读取失败/).closest(".error-box")!;
  fireEvent.click(alert.querySelector("button")!);
  await waitFor(() => expect(document.querySelector(".teaching-tiles")).not.toBeNull());
  await waitFor(() => expect(document.querySelector(".country-exposure")).not.toBeNull());
  expect(countriesSpy).toHaveBeenCalledTimes(2);
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("A taxed with w = 0 and B taxed: A's own line says why its X is 0, and B is the recorded row", async () => {
  const meta: Meta = { years: tenYears, countries: ["CAN", "ISR", "MEX"], sectors: ["B05_06"] };
  const groups = tenGroups();
  const series = tenSeries((countries, industry) => countries.flatMap((country) => tenRows(country, industry, country === "ISR" ? 0 : 0.3, true)));
  const save = mock(() => {});
  render(<ShockLab meta={meta} step={step} state={tenState({ compared: ["ISR", "MEX"], teaching_industry: "B05_06", teaching_example_chosen: true }, save)} />);
  await waitFor(() => expect(document.querySelector(".teaching-example-summary")).not.toBeNull());
  const [isr, mex] = summaryLines();
  expect(isr).toContain("被加税：2020 年 X = 0% × 25% = 0 个百分点（不向美国出口：w = 0，所以 X = 0）");
  expect(mex).toContain("被加税：2020 年 X = 30.00% × 25% = 7.50 个百分点");
  // No switch to B is announced: the old example-driven card is gone.
  expect(document.body.textContent).not.toMatch(/所以这里用|对比国家 B/);
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect((save.mock.calls.at(-1) as unknown[])[0]).toMatchObject({ teaching_country: "MEX" });
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("two countries not in the sample: plural wording in the one note under the selects", async () => {
  const meta: Meta = { years: tenYears, countries: ["CAN", "CHN", "MEX"], sectors: ["C29", "O"] };
  const groups = tenGroups();
  const series = tenSeries((countries, industry) => countries
    .filter(() => industry !== "O")
    .flatMap((country) => tenRows(country, industry, 0.5, true)));
  render(<ShockLab meta={meta} step={step} state={tenState({ compared: ["CHN", "MEX"], teaching_industry: "O", teaching_example_chosen: true })} />);
  await waitFor(() => expect(document.querySelector(".reg-boundary[role=status]")).not.toBeNull());
  expect(document.querySelector(".reg-boundary[role=status]")!.textContent).toBe(
    "CHN 中国、MEX 墨西哥 · O 公共管理与国防 不在回归样本里：这两个国家的这个行业在首年（2016 年）指标无法计算（例如没有出口或没有增加值），回归没有用到它们。请换国家或行业。",
  );
  expect(document.querySelectorAll(".reg-boundary")).toHaveLength(1);
  expect(document.querySelector(".teaching-x-reason")).toBeNull();
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("w and X carry enough digits that the shown w × τ gives the shown X by hand", () => {
  // CHN B05_06: w = 0.0985%, X = 0.0246 pp. Two decimals read "0.10% × 25% = 0.02", but 0.10 × 0.25 = 0.025.
  expect(workedNumbers(0.000985, 0.25, 0.000985 * 0.25)).toMatchObject({ w: "0.10", x: "0.025", xDecimals: 3 });
  // Normal values keep two decimals; a tiny one keeps two significant digits; an exact zero is "0".
  expect(workedNumbers(0.93, 0.25, 0.93 * 0.25)).toMatchObject({ w: "93.00", x: "23.25", xDecimals: 2 });
  expect(workedNumbers(0.000033, 0.25, 0.000033 * 0.25)).toMatchObject({ w: "0.0033", x: "0.00083" });
  expect(workedNumbers(0, 0.25, 0)).toMatchObject({ w: "0", x: "0" });
  // Every shown pair checks: the shown w × 25%, rounded half up to X's digits, is the shown X.
  for (let w = 0.0001; w < 0.02; w += 0.000137) {
    const shown = workedNumbers(w, 0.25, w * 0.25);
    const units = Number(shown.w) * 0.25 * 10 ** shown.xDecimals;
    expect((Math.floor(units + 0.5 + 1e-9) / 10 ** shown.xDecimals).toFixed(shown.xDecimals)).toBe(shown.x);
  }
});

test("a small X reads with the digits that check, in the example's X = w × τ line and the trend card", async () => {
  const meta: Meta = { years: tenYears, countries: ["CHN", "CRI", "MEX"], sectors: ["B05_06"] };
  const groups = tenGroups();
  const series = tenSeries((countries, industry) => countries.flatMap((country) => tenRows(country, industry, country === "CHN" ? 0.000985 : 0.3, country === "CHN")));
  render(<ShockLab meta={meta} step={step} state={tenState({ compared: ["CHN", "CRI"], teaching_industry: "B05_06", teaching_example_chosen: true })} />);
  await waitFor(() => expect(document.querySelector(".teaching-example-summary")).not.toBeNull());
  const [chn, cri] = summaryLines();
  expect(chn).toContain("被加税：2020 年 X = 0.10% × 25% = 0.025 个百分点");
  expect(cri).toContain("未被加税：2020 年 X = 30.00% × 0% = 0 个百分点");
  await waitFor(() => expect(document.querySelector(".comparison-summary")).not.toBeNull());
  expect(document.querySelectorAll(".comparison-summary > div")[0].textContent).toContain("0 → 0.025");
  expect(document.body.textContent).not.toContain("= 0.02 个百分点");
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

const RECORDED_CAN = {
  compared: ["CAN", "MEX"], teaching_industry: "C29", teaching_example_chosen: true,
  material_label: "例子：CAN 加拿大（被加税） 对 MEX 墨西哥（未被加税） · C29 汽车及零部件",
  teaching_observation: { country: "CAN", industry: "C29", year: 2020, teaching_export_share_w: 0.93, teaching_tariff_rate_tau: 0.25, teaching_tariff_exposure: 0.2325, version: "step10-tariff-teaching-v5" },
};

test("the USA as A with a valid recorded example: one note, and the recorded example's X and trend stay", async () => {
  const meta: Meta = { years: tenYears, countries: ["CAN", "MEX", "USA"], sectors: ["C29"] };
  const groups = tenGroups();
  const series = tenSeries((countries, industry) => countries.filter((country) => country !== "USA")
    .flatMap((country) => tenRows(country, industry, country === "CAN" ? 0.93 : 0.4, country === "CAN")));
  render(<ShockLab meta={meta} step={step} state={tenState(RECORDED_CAN)} />);
  fireEvent.change(screen.getByRole("combobox", { name: "例子国家" }), { target: { value: "USA" } });
  // The note under the selects says the recorded example is shown; no second line repeats it.
  await waitFor(() => expect(document.querySelector(".teaching-example-summary")).not.toBeNull());
  await waitFor(() => expect(document.body.textContent).toContain("下面仍显示已记录的例子"));
  // One note under the selects: the imposer, what to do, and what is shown instead.
  const notes = document.querySelectorAll(".reg-boundary");
  expect(notes).toHaveLength(1);
  expect(notes[0].textContent).toBe(
    "美国是加征关税的一方，按设计不在回归样本中，X 记为 0 只是定义（w 是“对美出口份额”，美国不会向自己出口），不是数据缺失，不能作为例子。请换一个国家。下面仍显示已记录的例子 CAN 加拿大 · C29 汽车及零部件（对比 MEX 墨西哥）。",
  );
  expect(materialHow()).toContain("当前选择暂不能记录");
  expect(materialHow()).not.toContain("按钮");
  expect(materialCard().querySelector(".material-card-action")).toBeNull();
  expect(document.body.textContent).not.toContain("见上面的说明");
  // The recorded example's own lines replace the selection's: CAN · C29 against MEX.
  expect(summaryLines()).toEqual([
    "CAN 加拿大 · C29 汽车及零部件被加税：2020 年 X = 93.00% × 25% = 23.25 个百分点",
    "MEX 墨西哥 · C29 汽车及零部件未被加税：2020 年 X = 40.00% × 0% = 0 个百分点",
  ]);
  expect(document.body.textContent).not.toContain("这里用已记录的例子计算");
  expect(document.body.textContent).not.toContain("下面显示的是已记录的例子。");
  await waitFor(() => expect(document.querySelector('[data-mark-year="2018"]')).not.toBeNull());
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("ISR · D outside the sample while ISR · S is recorded: one note, and the recorded example stays", async () => {
  const meta: Meta = { years: tenYears, countries: ["ISR", "USA"], sectors: ["D", "S"] };
  const groups = spyOn(api, "teachingGroups").mockResolvedValue({
    version: "step10-tariff-teaching-v5", years: tenYears, policy_year: 2018,
    sample: { rows: 10, entities: 2, countries: 1, industries: 2, taxed_countries: 1, untaxed_countries: 0, first_wave_countries: 1, second_wave_countries: 0 },
    industries: ["D", "S"], outcomes: {} as never, policy_years: [2018], baselines: {} as never, series: {} as never,
  });
  // ISR · D has no first-year data, so it is not in the sample.
  const series = tenSeries((countries, industry) => (industry === "D" ? [] : countries.flatMap((country) => tenRows(country, industry, 0.2, true))));
  const saved = {
    compared: ["ISR"], teaching_industry: "S", teaching_example_chosen: true,
    teaching_observation: { country: "ISR", industry: "S", year: 2020, teaching_export_share_w: 0.2, teaching_tariff_rate_tau: 0.25, teaching_tariff_exposure: 0.05, version: "step10-tariff-teaching-v5" },
  };
  render(<ShockLab meta={meta} step={step} state={tenState(saved)} />);
  fireEvent.change(screen.getByRole("combobox", { name: "行业" }), { target: { value: "D" } });
  await waitFor(() => expect(document.querySelector(".teaching-example-summary")).not.toBeNull());
  const notes = document.querySelectorAll(".reg-boundary");
  expect(notes).toHaveLength(1);
  expect(notes[0].textContent).toMatch(/^ISR 以色列 · D .* 不在回归样本里：这个国家的这个行业在首年（2016 年）指标无法计算（例如没有出口或没有增加值），回归没有用到它。请换一个国家或行业。下面仍显示已记录的例子 ISR 以色列 · S /);
  const [isr] = summaryLines();
  expect(isr).toStartWith("ISR 以色列 · S");
  expect(isr).toContain("被加税：2020 年 X = 20.00% × 25% = 5.00 个百分点");
  expect(summaryLines()).toHaveLength(1);
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("each country's trend card reads X at its own digits; the marker sits on 2018, the tariff's year", async () => {
  const meta: Meta = { years: tenYears, countries: ["CAN", "CHN"], sectors: ["C29"] };
  const groups = tenGroups();
  // CAN reads 23.25 (two decimals); CHN's tiny w needs three ("0.025").
  const series = tenSeries((countries, industry) => countries.flatMap((country) => tenRows(country, industry, country === "CAN" ? 0.93 : 0.000985, true)));
  render(<ShockLab meta={meta} step={step} state={tenState({ compared: ["CAN", "CHN"], teaching_industry: "C29", teaching_example_chosen: true })} />);
  await waitFor(() => expect(document.querySelector(".comparison-summary")).not.toBeNull());
  const cards = [...document.querySelectorAll(".comparison-summary > div")].map((card) => card.textContent);
  expect(cards[0]).toContain("+23.25 个百分点");
  expect(cards[0]).toContain("0 → 23.25");
  expect(cards[0]).not.toContain("23.250");
  expect(cards[1]).toContain("0 → 0.025");
  // The lines above the cards read X at the same digits.
  const [can, chn] = summaryLines();
  expect(can).toContain("= 93.00% × 25% = 23.25 个百分点");
  expect(chn).toContain("= 0.10% × 25% = 0.025 个百分点");
  const svg = document.querySelector('[data-mark-year="2018"]')!.closest("svg")!;
  const marker = Number(svg.querySelector('[data-mark-year="2018"] line')!.getAttribute("x1"));
  const dots = [...svg.querySelectorAll('[data-series-group="CAN"] circle')].map((dot) => Number(dot.getAttribute("cx")));
  // On the tariff's year, as the exchange-rate chart and steps 11–14 mark it.
  expect(marker).toBe(dots[2]);
  // The tariff tile names the year τ (and so X) rises from 0; the definition says it is 0 before.
  expect(document.querySelector(".teaching-tiles li.taxed")!.textContent).toContain("2018 年起");
  expect(document.querySelector(".teaching-definitions")!.textContent).toContain("美国加征的税率；加税前、未被加税的国家和非货物行业都是 0");
  expect(document.body.textContent).not.toContain("跳起来");
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("the yearly table shows w at one precision for every year of a unit (w is fixed at its first-year value)", async () => {
  const meta: Meta = { years: tenYears, countries: ["CRI", "ISR", "USA"], sectors: ["C29"] };
  const groups = tenGroups();
  // 0.248953 × 25% needs three decimals of w to check by hand; the zero-rate years must not drop back to two.
  const series = tenSeries((countries, industry) => countries.flatMap((country) => tenRows(country, industry, 0.248953, country === "ISR")));
  render(<ShockLab meta={meta} step={step} state={tenState({ compared: ["ISR"], teaching_industry: "C29", teaching_example_chosen: true })} />);
  await waitFor(() => expect(document.querySelectorAll(YEAR_TABLE_ROWS).length).toBe(5));
  const wCells = [...document.querySelectorAll(YEAR_TABLE_ROWS)].map((tr) => tr.children[2]?.textContent);
  expect(new Set(wCells).size).toBe(1);
  groups.mockRestore(); series.mockRestore();
});

test("step 10's year-by-year table lists country A first, then B", async () => {
  cleanup();
  const meta: Meta = { years: tenYears, countries: ["CAN", "MEX"], sectors: ["C29"] };
  const groups = tenGroups();
  // The server sends the rows in alphabetical order.
  const series = tenSeries((_countries, industry) => [...tenRows("CAN", industry, 0.93, true), ...tenRows("MEX", industry, 0.4, false)]);
  render(<ShockLab meta={meta} step={step} state={tenState({ compared: ["MEX", "CAN"], teaching_industry: "C29", teaching_example_chosen: true })} />);
  await waitFor(() => expect(document.querySelectorAll(YEAR_TABLE_ROWS).length).toBe(10));
  const firstCells = [...document.querySelectorAll(YEAR_TABLE_ROWS)].map((tr) => tr.children[0]?.textContent);
  expect(firstCells.slice(0, 5).every((name) => name === "MEX 墨西哥")).toBe(true);
  expect(firstCells.slice(5).every((name) => name === "CAN 加拿大")).toBe(true);
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("after the report is submitted, an unconfirmed step 10 selection is kept as browsing state", async () => {
  cleanup();
  const meta: Meta = { years: tenYears, countries: ["CAN", "CRI", "MEX"], sectors: ["C29", "C26"] };
  const groups = tenGroups();
  const series = tenSeries((countries, industry) => countries.flatMap((country) => tenRows(country, industry, 0.5, country === "CAN")));
  const views: unknown[] = [];
  const locked = { ...tenState(RECORDED_CAN, mock(() => {}), true), saveView: (patch: unknown) => views.push(patch) };
  const first = render(<ShockLab meta={meta} step={step} state={locked} />);
  fireEvent.change(screen.getByRole("combobox", { name: "对照国家（可选）" }), { target: { value: "CRI" } });
  await waitFor(() => expect(views.at(-1)).toEqual({ browse_selection: { first: "CAN", second: "CRI", industry: "C29" } }));
  first.unmount();
  // Coming back: the selection on screen is the browsed one; the recorded example (CAN vs MEX) is unchanged.
  const save = mock(() => {});
  render(<ShockLab meta={meta} step={step} state={tenState({ ...RECORDED_CAN, browse_selection: { first: "CAN", second: "CRI", industry: "C29" } }, save, true)} />);
  expect((screen.getByRole("combobox", { name: "对照国家（可选）" }) as HTMLSelectElement).value).toBe("CRI");
  await waitFor(() => expect(materialSummary()).toBe("例子：CAN 加拿大（被加税） 对 MEX 墨西哥（未被加税） · C29 汽车及零部件"));
  expect(materialHow()).toContain("已记录的是另一个例子");
  expect(materialHow()).toContain("报告已提交：浏览不再自动改动报告材料。");
  expect(save).not.toHaveBeenCalled();
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("goods only: a taxed country's service industry reads as not taxed, with a hint to pick a goods industry", async () => {
  const meta: Meta = { years: tenYears, countries: ["AUT", "CAN", "USA"], sectors: ["C29", "O"] };
  const groups = tenGroups();
  // CAN is on the taxed list, but O (public administration) is a service: τ stays 0, as for untaxed AUT.
  const series = tenSeries((countries, industry) => countries.flatMap((country) => tenRows(country, industry, 0.5, false)));
  const save = mock(() => {});
  render(<ShockLab meta={meta} step={step} state={tenState({ compared: ["CAN", "AUT"], teaching_industry: "O" }, save)} />);
  await waitFor(() => expect(document.querySelectorAll(".teaching-example-summary li")).toHaveLength(2));
  const items = [...document.querySelectorAll(".teaching-example-summary li")].map((item) => item.textContent);
  expect(items[0]).toContain("被加税国家，但这个行业不是货物，不加税：2020 年 X = 50.00% × 0% = 0 个百分点");
  expect(items[1]).toContain("未被加税：");
  expect(document.querySelector(".teaching-example-hint")!.textContent).toBe(
    "这个行业不是货物：美国只对农业、采矿业和制造业（A–C）加税，任何国家这个行业的 X 都是 0。换一个货物行业（如 C29 汽车及零部件）才能看到 X 的变化。",
  );
  expect(document.body.textContent).toContain("非货物行业不加税：两国这个行业的 X 都为 0，没有差距");
  await waitFor(() => expect(save).toHaveBeenCalled());
  expect((save.mock.calls.at(-1) as unknown[])[0]).toMatchObject({
    material_label: "例子：CAN 加拿大（被加税） 对 AUT 奥地利（未被加税） · O 公共管理与国防（非货物行业，不加税）",
    teaching_observation: { teaching_tariff_rate_tau: 0, teaching_tariff_exposure: 0 },
  });
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

for (const locked of [false, true]) test(`service labels already saved ${locked ? "in a submitted report" : "before submission"} recover after overview failure without changing material`, async () => {
  const meta: Meta = { years: tenYears, countries: ["AUT", "CAN", "USA"], sectors: ["C29", "O"] };
  const groups = tenGroups();
  const series = tenSeries((countries, industry) => countries.flatMap((country) => tenRows(country, industry, 0.5, false)));
  countriesSpy.mockRejectedValueOnce(new Error("network unavailable"));
  const saved = {
    compared: ["CAN", "AUT"], teaching_industry: "O", teaching_example_chosen: true,
    material_label: "例子：CAN 加拿大（未被加税） 对 AUT 奥地利（未被加税） · O 公共管理与国防",
    teaching_observation: { country: "CAN", industry: "O", year: 2020, teaching_export_share_w: 0.5, teaching_tariff_rate_tau: 0, teaching_tariff_exposure: 0, version: "step10-tariff-teaching-v5" },
  };
  const before = JSON.stringify(saved);
  const save = mock(() => {});
  try {
    render(<ShockLab meta={meta} step={step} state={tenState(saved, save, locked)} />);
    await screen.findByRole("alert");
    await waitFor(() => expect(document.querySelector(".teaching-example-summary")).not.toBeNull());
    expect(materialSummary()).toBe("例子：CAN 加拿大 对 AUT 奥地利 · O 公共管理与国防");
    expect(materialChip()).toBe("已记录");
    expect(summaryLines()[0]).toContain("该行业未加税（国家税况暂不可用）");
    expect(document.querySelector(".teaching-example-hint")?.textContent).toContain("也可能是行业不加税");
    // While overview is unavailable, saved material is never overwritten with an incomplete label.
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(materialSummary()).toBe("例子：CAN 加拿大（被加税） 对 AUT 奥地利（未被加税） · O 公共管理与国防（非货物行业，不加税）"));
    expect(series).toHaveBeenCalledTimes(1);
    if (locked) {
      expect(save).not.toHaveBeenCalled();
    } else {
      expect(save).toHaveBeenCalledTimes(1);
      expect(save).toHaveBeenCalledWith({
        material_label: "例子：CAN 加拿大（被加税） 对 AUT 奥地利（未被加税） · O 公共管理与国防（非货物行业，不加税）",
      });
    }
    expect(JSON.stringify(saved)).toBe(before);
  } finally {
    groups.mockRestore();
    series.mockRestore();
    cleanup();
  }
});

test("the recorded example fallback reports loading and failure, then retries only its own request", async () => {
  const meta: Meta = { years: tenYears, countries: ["CAN", "MEX", "USA"], sectors: ["C29"] };
  const groups = tenGroups();
  let rejectRecorded!: (error: Error) => void;
  let resolveRecorded!: (value: never) => void;
  let recordedCalls = 0;
  const series = spyOn(api, "teachingSeries").mockImplementation((countries, industry) => {
    if (countries.includes("USA")) return Promise.resolve({
      version: "step10-tariff-teaching-v5", disclaimer: "", total: 5, years: tenYears,
      rows: tenRows("MEX", industry, 0.4, false),
    } as never);
    recordedCalls += 1;
    return recordedCalls === 1
      ? new Promise<never>((_resolve, reject) => { rejectRecorded = reject; })
      : new Promise<never>((resolve) => { resolveRecorded = resolve; });
  });
  const saved = { ...RECORDED_CAN, browse_selection: { first: "USA", second: "MEX", industry: "C29" } };
  const before = JSON.stringify(saved);
  const save = mock(() => {});
  try {
    render(<ShockLab meta={meta} step={step} state={tenState(saved, save, true)} />);
    await screen.findByText("正在读取已记录例子的关税数据；报告材料保持不变…");
    expect(materialChip()).toBe("已记录");
    await act(async () => { rejectRecorded(new Error("network unavailable")); });
    expect(screen.getByRole("alert").textContent).toContain("已记录例子的关税数据读取失败");
    expect(screen.getByRole("alert").textContent).toContain("报告材料保持不变");
    fireEvent.click(screen.getByRole("button", { name: "重试已记录例子" }));
    await screen.findByText("正在读取已记录例子的关税数据；报告材料保持不变…");
    await act(async () => { resolveRecorded({
      version: "step10-tariff-teaching-v5", disclaimer: "", total: 10, years: tenYears,
      rows: [...tenRows("CAN", "C29", 0.93, true), ...tenRows("MEX", "C29", 0.4, false)],
    } as never); });
    await waitFor(() => expect(document.querySelector(".teaching-example-summary")).not.toBeNull());
    expect(document.body.textContent).toContain("关税暴露 X · 两国同一刻度");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(series.mock.calls.filter(([countries]) => countries.includes("USA"))).toHaveLength(1);
    expect(series.mock.calls.filter(([countries]) => countries.includes("CAN"))).toHaveLength(2);
    expect(countriesSpy).toHaveBeenCalledTimes(1);
    expect(groups).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
    expect(JSON.stringify(saved)).toBe(before);
  } finally {
    groups.mockRestore();
    series.mockRestore();
    cleanup();
  }
});

test("two taxed countries: the comparison country's jump sits beside the first one's, not hidden under it", async () => {
  const meta: Meta = { years: tenYears, countries: ["CAN", "MEX", "USA"], sectors: ["C29"] };
  const groups = tenGroups();
  const series = tenSeries((countries, industry) => countries.flatMap((country, index) => tenRows(country, industry, index ? 0.4 : 0.9, true)));
  render(<ShockLab meta={meta} step={step} state={tenState({ compared: ["CAN", "MEX"], teaching_industry: "C29" })} />);
  await waitFor(() => expect(document.querySelectorAll('polyline[data-series="MEX"]').length).toBeGreaterThan(1));
  const riserX = (country: string) => {
    const points = [...document.querySelectorAll(`polyline[data-series="${country}"]`)][1].getAttribute("points")!
      .split(" ").map((point) => point.split(",").map(Number));
    return points[1][0];
  };
  expect(riserX("MEX")).toBe(riserX("CAN") + 5);
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("teaching data v10: a service example of a second-wave country marks that country's start, said to be on goods", async () => {
  const waveOf = { CAN: 1, CRI: 2, BRN: 2 } as Record<string, number>;
  countriesSpy.mockResolvedValue({
    ...countriesOverview,
    version: "step10-tariff-teaching-v10",
    policy_years: [2018, 2019],
    waves: [
      { wave: 1, start_year: 2018, min_million_usd: 10000, countries: 1 },
      { wave: 2, start_year: 2019, min_million_usd: 1000, countries: 2 },
    ],
    countries: countriesOverview.countries.map((row) => ({
      ...row, wave: waveOf[row.country] ?? 0, start_year: { 1: 2018, 2: 2019 }[waveOf[row.country] ?? 0] ?? null,
    })),
  });
  const meta: Meta = { years: tenYears, countries: ["AUT", "CRI", "USA"], sectors: ["C29", "O"] };
  const groups = tenGroups();
  const series = tenSeries((countries, industry) => countries.flatMap((country) => tenRows(country, industry, 0.5, false)));
  render(<ShockLab meta={meta} step={step} state={tenState({ compared: ["CRI", "AUT"], teaching_industry: "O" })} />);
  await waitFor(() => expect(document.querySelector("[data-mark-year]")).not.toBeNull());
  // Not the first wave's 2018: CRI's own tariff began in 2019, and on goods only.
  expect(document.querySelector('[data-mark-year="2018"]')).toBeNull();
  expect(document.querySelector('[data-mark-year="2019"] text')!.textContent).toBe("2019 年第二批对货物加税");
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("a first-wave example beside a second-wave one: the exchange-rate chart marks both waves, as the X chart", async () => {
  const waveOf = { CAN: 1, CRI: 2 } as Record<string, number>;
  countriesSpy.mockResolvedValue({
    ...countriesOverview,
    policy_years: [2018, 2019],
    waves: [
      { wave: 1, start_year: 2018, min_million_usd: 10000, countries: 1 },
      { wave: 2, start_year: 2019, min_million_usd: 1000, countries: 1 },
    ],
    countries: countriesOverview.countries.map((row) => ({
      ...row, taxed: row.country in waveOf, wave: waveOf[row.country] ?? 0, start_year: { 1: 2018, 2: 2019 }[waveOf[row.country] ?? 0] ?? null,
    })),
  });
  const meta: Meta = { years: tenYears, countries: ["CAN", "CRI", "USA"], sectors: ["C29"] };
  const groups = tenGroups();
  const series = tenSeries((countries, industry) => countries.flatMap((country) => tenRows(country, industry, 0.5, true)));
  render(<ShockLab meta={meta} step={step} state={tenState({ compared: ["CAN", "CRI"], teaching_industry: "C29", teaching_example_chosen: true })} />);
  const controls = await waitFor(() => {
    const section = [...document.querySelectorAll("section")].find((node) => node.querySelector("h3")?.textContent?.startsWith("回归还控制"));
    expect(section?.querySelector("[data-mark-year]")).not.toBeNull();
    return section!;
  });
  expect([...controls.querySelectorAll("[data-mark-year] text")].map((node) => node.textContent)).toEqual(["2018 年第一批加税", "2019 年第二批加税"]);
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("two untaxed countries: no tariff year is marked on X's chart", async () => {
  const meta: Meta = { years: tenYears, countries: ["AUT", "MEX", "USA"], sectors: ["C29"] };
  const groups = tenGroups();
  const series = tenSeries((countries, industry) => countries.flatMap((country) => tenRows(country, industry, 0.5, false)));
  render(<ShockLab meta={meta} step={step} state={tenState({ compared: ["AUT", "MEX"], teaching_industry: "C29", teaching_example_chosen: true })} />);
  await waitFor(() => expect(document.querySelector(".teaching-example-summary")).not.toBeNull());
  await waitFor(() => expect(document.querySelector(".teaching-tiles")).not.toBeNull());
  expect(document.querySelector(".teaching-example-hint")!.textContent).toBe("两个国家都未被加税，X 一直为 0；可以把其中一个换成被加税的国家（如加拿大）。");
  expect(document.querySelector("[data-mark-year]")).toBeNull();
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("Wave 2-B: Step 10 integrates TariffExposureSlider, 3-tab Card 4 (lazy Tab 3 & click-to-select), and Card 5 real OECD trends", async () => {
  const meta: Meta = {
    years: tenYears,
    countries: ["AUT", "CAN", "CHN", "CRI", "MEX", "USA"],
    sectors: ["C26", "C29", "O"],
  };
  const groups = tenGroups();
  const series = tenSeries((selected, industry) =>
    selected.flatMap((country) =>
      tenRows(country, industry, country === "CAN" ? 0.5 : 0.3, country === "CAN" || country === "CRI"),
    ),
  );
  const save = mock(() => {});
  render(
    <ShockLab
      meta={meta}
      step={step}
      state={tenState({ compared: ["CAN", "AUT"], teaching_industry: "C29", teaching_example_chosen: true }, save)}
    />,
  );

  // 1. Card 2 TariffExposureSlider renders live X = w × τ without triggering session save when τ changes
  await waitFor(() => expect(document.querySelector(".tariff-exposure-slider")).not.toBeNull());
  const savesBeforeSlider = save.mock.calls.length;
  fireEvent.click(screen.getByRole("button", { name: "40%" }));
  expect(document.querySelector(".tes-formula")!.textContent).toContain("50.00% × 40% = 20.00 个百分点");
  expect(save.mock.calls.length).toBe(savesBeforeSlider);

  // 2. Card 4 3-tab switcher: default Tab 1 (国家排位), Tab 3 NOT fetched yet (lazy!)
  expect(teachingIndustriesSpy).toHaveBeenCalledTimes(0);
  const tablist = screen.getByRole("tablist", { name: "各国关税暴露展示视角" });
  expect(tablist.textContent).toContain("国家排位");
  expect(tablist.textContent).toContain("地理示意格");
  expect(tablist.textContent).toContain("行业暴露 X");

  // Click taxed bar CRI in Tab 1 -> updates 例子国家 to CRI
  const criBar = await waitFor(() => {
    const el = document.querySelector('g.country-exposure-bar[data-country="CRI"]');
    expect(el).not.toBeNull();
    return el!;
  });
  fireEvent.click(criBar);
  expect((screen.getByRole("combobox", { name: "例子国家" }) as HTMLSelectElement).value).toBe("CRI");

  // Click untaxed chip MEX in Tab 1 -> updates 对照国家（可选） to MEX (keeping taxed CRI as 例子国家)
  const mexChip = document.querySelector('.country-exposure-codes > span[data-country="MEX"]')!;
  fireEvent.click(mexChip);
  expect((screen.getByRole("combobox", { name: "例子国家" }) as HTMLSelectElement).value).toBe("CRI");
  expect((screen.getByRole("combobox", { name: "对照国家（可选）" }) as HTMLSelectElement).value).toBe("MEX");

  // 3. Switch to Tab 2 (地理示意格): renders border-safe EconomyGeoGrid with USA imposer disabled; clicking CAN updates 例子国家
  fireEvent.click(screen.getByRole("tab", { name: "地理示意格" }));
  expect(document.body.textContent).toContain("不含国界线，非行政区划地图");
  expect(document.querySelector('[data-code="USA"]')?.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(document.querySelector('[data-code="CAN"]')!);
  expect((screen.getByRole("combobox", { name: "例子国家" }) as HTMLSelectElement).value).toBe("CAN");
  expect(teachingIndustriesSpy).toHaveBeenCalledTimes(0);

  // 4. Switch to Tab 3 (行业暴露 X): lazy-fetches api.teachingIndustries and click-to-selects industry C26
  fireEvent.click(screen.getByRole("tab", { name: "行业暴露 X" }));
  await waitFor(() => expect(teachingIndustriesSpy).toHaveBeenCalledTimes(1));
  const c26Bar = await waitFor(() => {
    const el = document.querySelector('[data-industry="C26"]');
    expect(el).not.toBeNull();
    return el!;
  });
  fireEvent.click(c26Bar);
  expect((screen.getByRole("combobox", { name: "行业" }) as HTMLSelectElement).value).toBe("C26");

  // 5. Card 5 ObservedIndustryTrendsCard fetches real OECD trends for CHN (pre_covid)
  await waitFor(() =>
    expect(trendsSpy).toHaveBeenCalledWith(
      { country: "CHN", metric: "export_exposure_usa", postWindow: "pre_covid" },
      expect.anything(),
    ),
  );
  expect(document.querySelector(".observed-industry-trends-card")).not.toBeNull();

  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("F-09: while overview is pending, TariffExposureSlider uses row τ > 0 fallback and patches material_label once overview arrives", async () => {
  const meta: Meta = {
    years: tenYears,
    countries: ["AUT", "CAN", "USA"],
    sectors: ["C29"],
  };
  const groups = tenGroups();
  let resolveCountries!: (value: TeachingCountriesResponse) => void;
  countriesSpy.mockImplementationOnce(() => new Promise((resolve) => { resolveCountries = resolve; }));
  const series = tenSeries((selected, industry) =>
    selected.flatMap((country) => tenRows(country, industry, country === "CAN" ? 0.5 : 0.3, country === "CAN")),
  );
  const saves: Record<string, unknown>[] = [];
  function StatefulShock() {
    const [data, setData] = useState<Record<string, unknown> | undefined>(undefined);
    return (
      <ShockLab
        meta={meta}
        step={step}
        state={{
          data: data as never,
          save: (patch) => {
            saves.push(patch as Record<string, unknown>);
            setData((cur) => ({ ...(cur ?? {}), ...(patch as Record<string, unknown>) }));
          },
          complete: false,
          syncing: false,
          syncError: null,
          syncNow: () => {},
        }}
      />
    );
  }
  render(<StatefulShock />);
  await waitFor(() => expect(document.querySelector(".tariff-exposure-slider")).not.toBeNull());
  // CAN has τ = 25% in series rows -> slider knows CAN is taxed even before overview arrives!
  expect(document.querySelector(".tariff-exposure-slider")!.textContent).not.toContain("在课程默认情景中未被加税");
  expect(screen.getByRole("button", { name: "25% 默认" })).toBeTruthy();

  // Initial auto-save arrived before overview: material_label lacks tax suffixes
  await waitFor(() => expect(saves.length).toBe(1));
  expect(saves[0].material_label).toBe("例子：CAN 加拿大 对 AUT 奥地利 · C29 汽车及零部件");

  // Once overview resolves, material_label is patched with tax suffixes!
  await act(async () => { resolveCountries(countriesOverview); });
  await waitFor(() => expect(saves.at(-1)?.material_label).toBe("例子：CAN 加拿大（被加税） 对 AUT 奥地利（未被加税） · C29 汽车及零部件"));

  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("F-09: while overview fails on an untaxed single country (τ = 0), TariffExposureSlider suppresses untaxed claim via taxedKnown=false", async () => {
  const meta: Meta = { years: tenYears, countries: ["AUT", "CAN", "USA"], sectors: ["C29"] };
  const groups = tenGroups();
  countriesSpy.mockRejectedValueOnce(new Error("overview down"));
  const series = tenSeries((selected, industry) => selected.flatMap((country) => tenRows(country, industry, 0.4, false)));
  render(<ShockLab meta={meta} step={step} state={tenState({ compared: ["AUT"], teaching_industry: "C29", teaching_example_chosen: true })} />);
  await waitFor(() => expect(document.querySelector(".tariff-exposure-slider")).not.toBeNull());
  expect(document.querySelector(".tariff-exposure-slider")!.textContent).not.toContain("在课程默认情景中未被加税");
  groups.mockRestore();
  series.mockRestore();
  cleanup();
});

test("P2-08 & P2-11: ShockLab overview tabs support WAI-ARIA keyboard navigation, idempotent country clicks, and accurate geoItems hover actions", async () => {
  const meta: Meta = {
    years: tenYears,
    countries: ["AUT", "CAN", "CRI", "MEX", "USA"],
    sectors: ["C29"],
  };
  const groups = tenGroups();
  const series = tenSeries((selected, industry) =>
    selected.flatMap((country) => tenRows(country, industry, 0.4, country === "CAN" || country === "CRI")),
  );
  const saves: Record<string, unknown>[] = [];
  function StatefulDefault() {
    const [data, setData] = useState<Record<string, unknown> | undefined>(undefined);
    return (
      <ShockLab
        meta={meta}
        step={step}
        state={{
          data: data as never,
          save: (patch) => {
            saves.push(patch as Record<string, unknown>);
            setData((cur) => ({ ...(cur ?? {}), ...(patch as Record<string, unknown>) }));
          },
          complete: false,
          syncing: false,
          syncError: null,
          syncNow: () => {},
        }}
      />
    );
  }
  render(<StatefulDefault />);
  await waitFor(() => expect(saves.length).toBeGreaterThanOrEqual(1));
  expect(saves.at(-1)?.teaching_example_chosen).toBe(false);

  // Card 4 WAI-ARIA tabs: roving tabIndex, aria-controls, aria-labelledby, ArrowRight / End / Home / ArrowLeft
  const tablist = await screen.findByRole("tablist", { name: "各国关税暴露展示视角" });
  const card4 = tablist.closest("section")!;
  const tabs = [...tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  expect(tabs).toHaveLength(3);
  expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1]);
  const panel0 = within(card4).getByRole("tabpanel");
  expect(tabs[0].getAttribute("aria-controls")).toBe(panel0.id);
  expect(panel0.getAttribute("aria-labelledby")).toBe(tabs[0].id);

  tabs[0].focus();
  fireEvent.keyDown(tabs[0], { key: "ArrowRight" });
  expect(document.activeElement).toBe(tabs[1]);
  expect(tabs[1].getAttribute("aria-selected")).toBe("true");
  const panel1 = within(card4).getByRole("tabpanel");
  expect(tabs[1].getAttribute("aria-controls")).toBe(panel1.id);
  expect(panel1.getAttribute("aria-labelledby")).toBe(tabs[1].id);

  // In geo grid: default selection is CAN (first, taxed) vs AUT (second, untaxed since AUS not in meta)
  // Clicking CAN (already first) and AUT (already second) must NOT flip teaching_example_chosen to true!
  const savesBefore = saves.length;
  fireEvent.click(document.querySelector('[data-code="CAN"]')!);
  fireEvent.click(document.querySelector('[data-code="AUT"]')!);
  expect(saves.length).toBe(savesBefore);
  expect(saves.at(-1)?.teaching_example_chosen).toBe(false);

  // Hovering CAN shows 当前已是例子国家; hovering AUT shows 当前已是对照国家; hovering MEX (another untaxed) shows 点击设为对照国家
  fireEvent.mouseMove(document.querySelector('[data-code="CAN"]')!, { clientX: 20, clientY: 20 });
  expect(document.querySelector(".hover-tip")?.textContent).toContain("当前已是例子国家");
  fireEvent.mouseMove(document.querySelector('[data-code="AUT"]')!, { clientX: 20, clientY: 20 });
  expect(document.querySelector(".hover-tip")?.textContent).toContain("当前已是对照国家");
  fireEvent.mouseMove(document.querySelector('[data-code="MEX"]')!, { clientX: 20, clientY: 20 });
  expect(document.querySelector(".hover-tip")?.textContent).toContain("点击设为对照国家");

  fireEvent.keyDown(tabs[1], { key: "End" });
  expect(document.activeElement).toBe(tabs[2]);
  expect(tabs[2].getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(tabs[2], { key: "Home" });
  expect(document.activeElement).toBe(tabs[0]);
  expect(tabs[0].getAttribute("aria-selected")).toBe("true");

  groups.mockRestore();
  series.mockRestore();
  cleanup();
});
