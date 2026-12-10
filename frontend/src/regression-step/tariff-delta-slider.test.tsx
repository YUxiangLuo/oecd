import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { RegressionResponse } from "../types";
import { TEACHING_MODEL_VERSION } from "./saved-run";
import { computeTariffDelta, selectDeltaSliderExample, TariffDeltaSlider } from "./tariff-delta-slider";

afterEach(cleanup);

function makeResponse(overrides?: Partial<RegressionResponse["result"]>, depvarKind: "share" | "length" | "position" | "network" = "share"): RegressionResponse {
  return {
    design: {
      outcome: depvarKind === "network" ? "network" : depvarKind === "length" || depvarKind === "position" ? "length" : "trade",
      baseline: depvarKind === "network" ? "weighted_degree" : depvarKind === "length" ? "PLv_GVC" : depvarKind === "position" ? "GVCPs" : "FVA_share",
      depvar: "y",
      depvar_label: "Y",
      depvar_kind: depvarKind,
      granularity: "country_industry",
      shock_type: "tariff",
      shock_col: "teaching_tariff_exposure",
      treated_col: "",
      method: "twfe_intensity",
      control_mode: "none",
      interaction: false,
      price_mode: "nominal",
      scenario: "clean",
      scenario_label: "教学",
      sample_filter: "排除 ROW",
      exclude_row: true,
      controls: [],
      control_labels: {},
      equation: "Y = beta X + entity FE + year FE",
      equation_parts: [],
      panel_file: "teaching.csv",
      entity: "entity_id",
      cluster: "country",
      spec: { x_lags: [0, 1], controls: [], fixed_effects: ["country_industry", "year"] },
    },
    result: {
      depvar: "y",
      coefs: [
        { name: "teaching_tariff_exposure", coef: -0.33, se: 0.02, t: -16, p: 0.0001, stars: "***", ci_low: -0.37, ci_high: -0.29 },
        { name: "teaching_tariff_exposure_lag1", coef: -0.22, se: 0.02, t: -11, p: 0.0001, stars: "***", ci_low: -0.26, ci_high: -0.18 },
      ],
      cumulative: { name: "cumulative", coef: -0.55, se: 0.01, t: -55, p: 0.0001, stars: "***", ci_low: -0.57, ci_high: -0.53 },
      n_obs: 16000,
      n_entities: 3200,
      n_times: 5,
      n_clusters: 75,
      r2_within: 0.25,
      depvar_mean: 0.3,
      depvar_std: 0.1,
      depvar_within_std: 0.05,
      diagnostics: {},
      notes: [],
      status: "ok",
      status_reasons: [],
      support: {
        treated_clusters: 37,
        untreated_clusters: 38,
        treated_entities: 1500,
        untreated_entities: 1700,
        total_entities: 3200,
        reversal_entities: [],
        reversal_share: 0,
        absorbing: true,
        status: "ok",
        reasons: [],
        min_treated_clusters: 5,
        max_reversal_share: 0,
        suppress_inference: false,
      },
      root_mse: null,
      ...overrides,
    },
    benchmark: { backend: "test", policy_coefs: [], max_abs_coef_diff: 0, max_abs_se_diff: 0, coef_check_passed: true, se_check_mode: "test", notes: [] },
    model_snapshot: { version: TEACHING_MODEL_VERSION, x_columns: ["teaching_tariff_exposure", "teaching_tariff_exposure_lag1"], y_column: "y", entity: "entity_id", time: "year", fixed_effects: ["entity", "year"], controls: [], interactions: [], seed: 1, beta: -0.55, tariff_path: [], disclaimer: "教学" },
    variable_catalog: [],
    disclaimer: "教学",
  };
}

describe("Steps 11–14 post-run linear ΔY tariff slider", () => {
  test("computes linear ΔY, 95% interval, and SD delta cleanly across share and length units", () => {
    const shareResp = makeResponse();
    const coef = shareResp.result.cumulative!;
    // w = 0.80, τ = 25% -> X = 20 pp -> ΔY = -0.55 * 20 = -11.00 pp, CI = [-11.40, -10.60] pp.
    const c25 = computeTariffDelta({ outcome: "trade", response: shareResp, coefficient: coef, w: 0.8, tauPercent: 25 });
    expect(c25.xText).toBe("20.00");
    expect(c25.deltaText).toBe("-11.00 个百分点");
    expect(c25.ciText).toBe("[-11.40, -10.60] 个百分点");
    expect(c25.sdText).toContain("个标准差");
    expect(c25.suppressed).toBe(false);

    // At τ = 0%, X = 0 and ΔY = 0 (unsigned zero interval and 2-decimal SD).
    const c0 = computeTariffDelta({ outcome: "trade", response: shareResp, coefficient: coef, w: 0.8, tauPercent: 0 });
    expect(c0.xText).toBe("0");
    expect(c0.deltaText).toBe("0.00 个百分点");
    expect(c0.ciText).toBe("[0.00, 0.00] 个百分点");
    expect(c0.sdText).toBe("0.00 个标准差");

    // Zero pre-shock US export share w = 0 also produces zero exposure even when τ > 0.
    const w0 = computeTariffDelta({ outcome: "trade", response: shareResp, coefficient: coef, w: 0, tauPercent: 25 });
    expect(w0.deltaText).toBe("0.00 个百分点");
    expect(w0.ciText).toBe("[0.00, 0.00] 个百分点");
    expect(w0.sdText).toBe("0.00 个标准差");

    // Length unit scales coef by 0.01 per 1 pp of X.
    const lengthResp = makeResponse({
      cumulative: { name: "cumulative", coef: -1.8, se: 0.1, t: -18, p: 0.0001, stars: "***", ci_low: -2.0, ci_high: -1.6 },
      depvar_within_std: 0.5,
    }, "length");
    const cl = computeTariffDelta({ outcome: "length", response: lengthResp, coefficient: lengthResp.result.cumulative!, w: 0.5, tauPercent: 40 });
    // X = 20 pp -> ΔY = (-1.8 * 0.01) * 20 = -0.3600 个长度单位, CI = [-0.4000, -0.3200]
    expect(cl.xText).toBe("20.00");
    expect(cl.deltaText).toBe("-0.3600 个长度单位");
    expect(cl.ciText).toBe("[-0.4000, -0.3200] 个长度单位");

    const cl0 = computeTariffDelta({ outcome: "length", response: lengthResp, coefficient: lengthResp.result.cumulative!, w: 0.5, tauPercent: 0 });
    expect(cl0.deltaText).toBe("0.0000 个长度单位");
    expect(cl0.ciText).toBe("[0.0000, 0.0000] 个长度单位");
    expect(cl0.sdText).toBe("0.00 个标准差");
  });

  test("selects taxed goods example with positive w and updates live on slider/chip/reset", () => {
    const resp = makeResponse();
    const examples = [
      { label: "USA 美国·C29", x: 0, imposer: true },
      { label: "CAN 加拿大·C29", x: 0.2, w: 0.8, tau: 0.25 },
      { label: "AUS 澳大利亚·C29", x: 0, w: 0.1, tau: 0 },
    ];
    expect(selectDeltaSliderExample(examples)?.label).toBe("CAN 加拿大·C29");

    const view = render(<TariffDeltaSlider outcome="trade" response={resp} examples={examples} metricLabel="外国增加值项占比" />);
    expect(view.container.textContent).toContain("CAN 加拿大·C29");
    expect(view.container.textContent).toContain("-11.00 个百分点");
    expect(view.container.textContent).toContain("[-11.40, -10.60] 个百分点");
    expect(view.container.textContent).toContain("基于本步默认线性模型的当期＋滞后合计系数做局部线性换算（不改变已保存结果，非一般均衡预测）");
    expect(view.container.textContent).toContain("换算使用未四舍五入的完整系数精度");

    fireEvent.click(screen.getByRole("button", { name: "40%" }));
    expect(view.container.textContent).toContain("32.00 个百分点");
    expect(view.container.textContent).toContain("-17.60 个百分点");

    fireEvent.click(screen.getByRole("button", { name: "恢复 25%" }));
    expect(view.container.textContent).toContain("-11.00 个百分点");
  });

  test("hides 95% interval and SD when inference is suppressed, and omits slider without eligible w > 0", () => {
    const suppressed = makeResponse({
      status: "insufficient",
      support: { ...makeResponse().result.support!, status: "insufficient", suppress_inference: true },
    });
    const view = render(
      <TariffDeltaSlider outcome="trade" response={suppressed} examples={[{ label: "CAN 加拿大·C29", x: 0.2, w: 0.8, tau: 0.25 }]} />,
    );
    expect(view.container.textContent).toContain("推断受限：当前仅展示线性点换算，不显示 95% 区间");
    expect(view.container.textContent).not.toContain("[-11.40, -10.60]");
    expect(view.container.textContent).not.toContain("个标准差");
    view.unmount();

    const noEligible = render(
      <TariffDeltaSlider outcome="trade" response={makeResponse()} examples={[{ label: "CAN 加拿大·O", x: 0, w: 0.5, tau: 0, service: true }]} />,
    );
    expect(noEligible.container.innerHTML).toBe("");
  });
});
