from gvcsim.regression import service as regression_service
import copy
import json
import re
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from gvcsim.report_labels import country_label

from gvcsim import (
    artifacts,
    config,
    quizzes,
    report_observed,
    report_saved_run,
    shock_catalog,
    shocks as shock_module,
    teaching_report,
)
from gvcsim.data import output_quality, quality, raw_icio, regression_quality
from gvcsim.data.citations import artifact_data_sources
from gvcsim.data.raw_icio import DimensionContract, raw_dimensions_metadata
from gvcsim.regression import teaching
from gvcsim.regression.teaching import VERSION as TEACHING_VERSION
from gvcsim.regression.teaching import X_COLUMN, model_snapshot, variable_catalog
from gvcsim.report_common import _number
from gvcsim.report_render import _experiment_sections, _fixed4, _lag_timing_lines, _qc_release_summary

from gvcsim.session import empty_session, make_record
from gvcsim.teaching_report import (
    REFLECTION_TEXT_LIMIT,
    GATE_STEPS,
    ReportGateError,
    build,
    check_gate,
    check_material_gate,
)


@pytest.fixture(autouse=True)
def rendering_server_results(monkeypatch):
    """These tests isolate formatting/gates with explicit server-result fixtures.

    Their miniature release has no taxable X and cannot estimate the course
    model. Saved fixtures stand in for authoritative server output here only;
    test_report_computation covers actual computation and browser tampering.
    """
    from gvcsim import report_build

    monkeypatch.setattr(
        report_build, "server_runs", lambda session, _panel, _release: report_saved_run._saved_runs(session)
    )


def test_sustained_exposure_reading_distinguishes_terms_from_years():
    design = {"depvar_kind": "share", "spec": {"x_lags": [0, 1]}}
    result = {
        "coefs": [
            {"name": "teaching_tariff_exposure", "coef": -0.33},
            {"name": "teaching_tariff_exposure_lag1", "coef": -0.22},
        ],
        "cumulative": {"coef": -0.55, "ci_low": -0.57, "ci_high": -0.53},
    }
    lines = _lag_timing_lines("trade", design, result)
    assert "| 第一年 | 当期 X 项 | -0.33 个百分点 |" in lines
    assert "| 第二年及以后 | 当期 X 项＋上一年 X 项 | -0.55 个百分点 |" in lines
    assert "上一年 X 项（L1.X）：-0.22 个百分点" in lines[0]
    assert _lag_timing_lines("trade", {"spec": {"x_lags": [0, 2]}}, result) == []
    assert _lag_timing_lines("trade", design, {"coefs": result["coefs"][:1]}) == []


@pytest.mark.parametrize(
    ("outcome", "coef", "low", "high", "effect", "interval"),
    [
        ("length", 0.0305694, -0.04700555, 0.10814435, "+0.0003 个长度单位", "[-0.0005, +0.0011] 个长度单位"),
        ("trade", 0.37101, -0.00428547, 0.746307, "+0.37 个百分点", "[-0.0043, +0.75] 个百分点"),
        ("production", 0, -0.01, 0.01, "+0.00 个百分点", "[-0.01, +0.01] 个百分点"),
        # The weak Y: under 0.1 point it keeps 3 decimals, as the page headline does.
        ("production", 0.00752, -0.0112, 0.0262, "+0.008 个百分点", "[-0.011, +0.026] 个百分点"),
    ],
)
def test_report_small_effects_match_card_precision(outcome, coef, low, high, effect, interval):
    _, rendered_effect, rendered_interval = teaching_report._natural_effect(
        outcome,
        {"method": "twfe_intensity"},
        {"status": "ok"},
        {"name": "tariff_shock", "coef": coef, "ci_low": low, "ci_high": high},
    )
    assert rendered_effect == effect
    assert rendered_interval == interval


@pytest.mark.parametrize(
    ("kind", "coef", "low", "high", "std", "effect", "interval"),
    [
        (
            "length",
            -1.8414,
            -1.92,
            -1.76,
            0.58,
            # At 3 decimals the upper end would read as the estimate ("[-0.019, -0.018]"): one more decimal.
            "-0.0184 个长度单位（幅度约 0.032 个标准差）",
            "[-0.0192, -0.0176] 个长度单位（约 [-0.033, -0.030] 个标准差）",
        ),
        (
            "position",
            -0.21,
            -0.30,
            -0.12,
            0.17,
            "-0.0021（幅度约 0.012 个标准差）",
            "[-0.0030, -0.0012]（约 [-0.018, -0.007] 个标准差）",
        ),
    ],
)
def test_report_step13_sizes_are_in_standard_deviations_like_step_14(kind, coef, low, high, std, effect, interval):
    """Step 13 states its size as step 14 does (and as both bar charts draw it): in standard deviations,
    unsigned after 幅度约, not against the sample mean."""
    _, rendered_effect, rendered_interval = teaching_report._natural_effect(
        "length",
        {"method": "twfe_intensity", "depvar_kind": kind},
        {"status": "ok", "depvar_mean": 3.95, "depvar_within_std": std},
        {"name": "teaching_tariff_exposure", "coef": coef, "ci_low": low, "ci_high": high},
    )
    assert rendered_effect == effect
    assert rendered_interval == interval
    assert "样本均值" not in rendered_effect


def test_report_numbers_never_print_a_negative_zero():
    # As on the page (stripNegativeZero / signed): a value that rounds to zero carries no minus sign.
    assert teaching_report._signed(-0.0, 3) == "+0.000"
    assert _number(-0.0) == "0"
    assert _fixed4(-0.00001) == "0.0000"
    assert _fixed4(-0.4109) == "-0.4109"


def test_report_tiny_nonzero_numbers_and_standardized_effect_preserve_sign():
    assert float(teaching_report._signed(1e-30, 3)) > 0
    assert float(teaching_report._signed(-1e-30, 3)) < 0
    _, effect, _ = teaching_report._natural_effect(
        "network",
        {"method": "twfe_intensity"},
        {"status": "ok", "depvar_within_std": 2000},
        {"name": "tariff_shock", "coef": -690.746, "ci_low": -15099, "ci_high": 13718},
    )
    # The standard-deviation size is unsigned (the leading estimate carries the sign) but never rounds to 0.
    assert effect.startswith("-6.91 个模拟分数单位") and "幅度约 0.003 个标准差" in effect


def test_report_network_interval_in_standard_deviations_never_shows_equal_ends():
    _, effect, interval = teaching_report._natural_effect(
        "network",
        {"method": "twfe_intensity"},
        {"status": "ok", "depvar_within_std": 856},
        {"name": "teaching_tariff_exposure", "coef": -4010.70, "ci_low": -4109.84, "ci_high": -3911.56},
    )
    assert interval.endswith("（约 [-0.048, -0.046] 个标准差）")
    # The point size keeps the interval's digits, as on the page: 0.047, not 0.05 outside its own interval.
    assert effect.endswith("（幅度约 0.047 个标准差）")


def test_report_appendix_counts_taxed_records_by_x_without_causal_wording():
    from gvcsim.report_render import _technical_support_lines

    support = {"treated_entities": 1854, "treated_clusters": 44, "untreated_entities": 1346, "untreated_clusters": 31}
    text = "\n".join(_technical_support_lines({}, {}, support))
    assert (
        "加税情况：X 大于 0 的国家×行业 1,854 个（来自 44 个国家）；X 始终为 0 的 1,346 个（含 31 个国家的全部行业）。"
        in text
    )
    assert "受关税影响" not in text and "没受影响" not in text


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (2.7231068455073544e-24, "<0.0001"),
        (0, "<0.0001"),
        (0.00009999, "<0.0001"),
        (0.0001, "0.0001"),
        (0.0256, "0.0256"),
        (0.0009587, "0.0010"),
        (1, "1.0000"),
        (None, "—"),
    ],
)
def test_report_p_value_precision_matches_table_and_tooltip(value, expected):
    assert _number(value, p_value=True) == expected
    # Formatting a p value must not alter ordinary numeric zeroes in the report.
    assert _number(0) == "0"


REPORT_RAW_CONTRACT = DimensionContract(
    "teaching-report-release-fixture", 1, ("AAA", "BBB", "USA", "ROW"), ("s1",), ("HFCE",)
)
REPORT_YEARS = list(range(2016, 2021))


@pytest.fixture(autouse=True)
def _isolated_report_release_raw_source(tmp_path, monkeypatch):
    # Report tests build a separate compact raw contract; do not misclassify
    # that unmarked temporary directory as the workflow's CI synthetic source.
    monkeypatch.delenv("GVCSIM_CI_SYNTHETIC", raising=False)
    raw_dir = tmp_path.parent / f"{tmp_path.name}-raw"
    raw_dir.mkdir()
    payload = "\n".join(
        [
            "V1,AAA_s1,BBB_s1,USA_s1,ROW_s1,AAA_HFCE,BBB_HFCE,USA_HFCE,ROW_HFCE,OUT",
            "AAA_s1,1,2,0,0,2,0,0,0,5",
            "BBB_s1,3,1,0,0,0,2,0,0,6",
            "USA_s1,0,1,1,0,0,0,2,0,4",
            "ROW_s1,1,0,0,1,0,0,0,2,4",
            "TLS,0.1,0.1,0.1,0.1,0.1,0.1,0.1,0.1,0.1",
            "VA,0.1,0.1,0.1,0.1,0.1,0.1,0.1,0.1,0.1",
            "OUT,0.1,0.1,0.1,0.1,0.1,0.1,0.1,0.1,0.1",
        ]
    )
    for year in REPORT_YEARS:
        (raw_dir / f"ICIO2023_{year}.csv").write_text(payload, encoding="utf-8")
    monkeypatch.setattr(config, "RAW_DATA_DIR", raw_dir)
    monkeypatch.setattr(raw_icio, "production_dimension_contract", lambda: REPORT_RAW_CONTRACT)
    monkeypatch.setattr(
        shock_module,
        "EVENTS",
        [
            shock_module.TariffEvent(
                name="fixture tariff AAA",
                imposer="BBB",
                targets=("AAA",),
                announced="2019-01-01",
                effective="2019-01-01",
                rates={"s1": {2019: 0.02}},
            ),
            shock_module.TariffEvent(
                name="fixture tariff BBB",
                imposer="AAA",
                targets=("BBB",),
                announced="2020-01-01",
                effective="2020-01-01",
                rates={"s1": {2020: 0.03}},
            ),
        ],
    )
    monkeypatch.setattr(
        shock_module,
        "ENTITY_LIST_EVENTS",
        [
            shock_module.EntityListEvent(
                name="fixture sanction BBB",
                shock_type="sanctions",
                targets=("BBB",),
                announced="2019-01-01",
                effective="2019-01-01",
                intensities={"s1": {2019: 0.02, 2020: 0.02}},
                entities=("fixture entity",),
            ),
            shock_module.EntityListEvent(
                name="fixture sanction AAA",
                shock_type="sanctions",
                targets=("AAA",),
                announced="2020-01-01",
                effective="2020-01-01",
                intensities={"s1": {2020: 0.03}},
                entities=("fixture entity",),
            ),
            shock_module.EntityListEvent(
                name="fixture export control AAA",
                shock_type="export_control",
                targets=("AAA",),
                announced="2019-01-01",
                effective="2019-01-01",
                intensities={"s1": {2019: 0.02, 2020: 0.02}},
                entities=("fixture entity",),
            ),
            shock_module.EntityListEvent(
                name="fixture export control BBB",
                shock_type="export_control",
                targets=("BBB",),
                announced="2020-01-01",
                effective="2020-01-01",
                intensities={"s1": {2020: 0.03}},
                entities=("fixture entity",),
            ),
        ],
    )
    raw_icio.clear_raw_validation_cache()
    artifacts.clear_artifact_caches()
    yield
    raw_icio.clear_raw_validation_cache()
    artifacts.clear_artifact_caches()


def _checks(scope: str) -> list[dict]:
    kinds = {
        quality.QC_SCOPE_ICIO: list(quality.QC_EXPECTED_KINDS[quality.QC_SCOPE_ICIO]),
        quality.QC_SCOPE_CONTROLS: list(quality.QC_EXPECTED_KINDS[quality.QC_SCOPE_CONTROLS]),
        quality.QC_SCOPE_SHOCKS: list(quality.QC_EXPECTED_KINDS[quality.QC_SCOPE_SHOCKS]),
    }[scope]
    return [
        {
            "name": name,
            "kind": kinds[index],
            "passed": True,
            "detail": "ok",
            "warnings": [],
            "severity": "ok",
        }
        for index, name in enumerate(quality.QC_EXPECTED_CHECKS[scope])
    ]


def _rewrite_metadata(path: Path, metadata: dict) -> None:
    payload = {
        key: value
        for key, value in metadata.items()
        if key
        not in {
            artifacts.ARTIFACT_MANIFEST_NAME,
            artifacts.METADATA_DIGEST_NAME,
            "artifact_contract_version",
        }
    }
    artifacts.write_dataset_metadata(path, payload)
    artifacts.clear_artifact_caches()


def _write_output_artifacts(path: Path, years: list[int]) -> dict[str, dict]:
    country_panels = []
    industry_panels = []
    for year in years:
        rows = []
        for country, weighted_in, weighted_out in (
            ("AAA", 3.0, 4.0),
            ("BBB", 4.0, 3.0),
            ("USA", 2.0, 2.0),
            ("ROW", 2.0, 2.0),
        ):
            variant = country == "BBB"
            plv = 2.2 if variant else 2.0
            row = {
                "country": country,
                "year": year,
                "DVAex": 4.0,
                "DVArt": 1.0,
                "DDC": 0.0 if variant else 1.0,
                "FVA": 3.0 if variant else 2.0,
                "FDC": 1.0,
                "taxsub": 1.0,
                "EXDVA": 5.0,
                "SVA": 10.0,
                "1_VA_D": 3.0 if variant else 4.0,
                "2_VA_RT": 2.0,
                "3_VA_GVC": 5.0 if variant else 4.0,
                "3a_VA_GVC_S": 0.5 if variant else 1.0,
                "3b_VA_GVC_C": 4.5 if variant else 3.0,
                "FGY": 10.0,
                "1_FGY_D": 4.0,
                "2_FGY_RT": 2.0,
                "3_FGY_GVC": 4.0,
                "3a_FGY_GVC_S": 1.0,
                "3b_FGY_GVC_C": 3.0,
                "PLv": plv,
                "PLv_D": plv,
                "PLv_RT": plv,
                "PLv_GVC": plv,
                "PLy": 2.0,
                "PLy_D": 2.0,
                "PLy_RT": 2.0,
                "PLy_GVC": 2.0,
                "Pos_TPL": plv / 2.0,
                "GVCPs": plv / 2.0,
                "degree": 2.0,
                "indegree": 1.0,
                "outdegree": 1.0,
                "weighted degree": weighted_in + weighted_out,
                "weighted indegree": weighted_in,
                "weighted outdegree": weighted_out,
                "Eccentricity": 1.0,
                "closnesscentrality": 1.0,
                "harmonicclosnesscentrality": 1.0,
                "betweenesscentrality": 0.1 if variant else 0.0,
                "eigencentrality": 1.0,
            }
            rows.append(row)
        country = pd.DataFrame(rows)
        industry = pd.DataFrame([dict(row, industry="s1") for row in rows])
        country.to_csv(path / f"indicators_country_{year}.csv", index=False)
        industry.to_csv(path / f"indicators_industry_{year}.csv", index=False)
        pd.DataFrame(
            [
                {"year": year, "source": "AAA", "target": "BBB", "flow": 4.0},
                {"year": year, "source": "BBB", "target": "AAA", "flow": 3.0},
                # Complete edge table: each source's flows add up to its weighted outdegree.
                {"year": year, "source": "USA", "target": "ROW", "flow": 2.0},
                {"year": year, "source": "ROW", "target": "USA", "flow": 2.0},
            ]
        ).to_csv(path / f"network_edges_{year}.csv", index=False)
        pd.DataFrame(
            [
                {
                    "country": country_code,
                    "sector": "s1",
                    "imposer": imposer,
                    "year": year,
                    "bilateral_exports": bilateral,
                    "total_exports": total,
                    "export_exposure": bilateral / total,
                }
                for country_code, total, flows in (
                    (
                        "AAA",
                        2.0,
                        {"AAA": 0.0, "BBB": 2.0, "USA": 0.0, "ROW": 0.0, "EU": 0.0},
                    ),
                    (
                        "BBB",
                        3.0,
                        {"AAA": 3.0, "BBB": 0.0, "USA": 0.0, "ROW": 0.0, "EU": 0.0},
                    ),
                    (
                        "USA",
                        1.0,
                        {"AAA": 0.0, "BBB": 1.0, "USA": 0.0, "ROW": 0.0, "EU": 0.0},
                    ),
                    (
                        "ROW",
                        1.0,
                        {"AAA": 1.0, "BBB": 0.0, "USA": 0.0, "ROW": 0.0, "EU": 0.0},
                    ),
                )
                for imposer, bilateral in flows.items()
            ]
        ).to_csv(path / f"export_exposure_{year}.csv", index=False)
        for frame in (country, industry):
            frame["gross_exports"] = 10.0
            frame["FVA_share"] = frame["FVA"] / frame["gross_exports"]
            frame["3b_VA_GVC_C_share"] = frame["3b_VA_GVC_C"] / frame["SVA"]
            frame["3_VA_GVC_share"] = frame["3_VA_GVC"] / frame["SVA"]
            for index, column in enumerate(regression_quality.REGRESSION_CONTROL_FIELDS):
                frame[column] = float(index + 1)
        industry["entity_id"] = industry["country"] + "_" + industry["industry"]
        country_panels.append(country)
        industry_panels.append(industry)
    country_panel = pd.concat(country_panels, ignore_index=True)
    industry_panel = pd.concat(industry_panels, ignore_index=True)
    for frame in (country_panel, industry_panel):
        first_year = frame.groupby("country")["year"].transform("min")
        frame.loc[frame["year"].eq(first_year), ["gdp_proxy_growth", "exports_proxy_growth"]] = np.nan
    exposure = pd.concat(
        [pd.read_csv(path / f"export_exposure_{year}.csv") for year in years],
        ignore_index=True,
    )
    exposure.loc[exposure["imposer"].eq("EU"), list(shock_module.EXPOSURE_LOOKUP_COLUMNS)].to_csv(
        path / shock_module.EXPOSURE_LOOKUP_FILE, index=False
    )
    shock_panel = shock_module.demo_shock_panel(
        ["AAA", "BBB", "USA", "ROW"],
        ["s1"],
        years,
        export_exposure=exposure,
        exposure_mode=shock_module.EXPOSURE_MODE_FIXED_PRETREATMENT,
    )
    shock_fields = [
        *(column for pair in shock_module.SHOCK_SPECS.values() for column in pair),
        "tariff_shock_contemporaneous",
        "treated_contemporaneous",
        "tariff_exposure_mode",
    ]
    industry_panel = industry_panel.merge(
        shock_panel[["country", "sector", "year", *shock_fields]].rename(columns={"sector": "industry"}),
        on=["country", "industry", "year"],
        how="left",
        validate="one_to_one",
    )
    country_panel = country_panel.merge(
        shock_panel[["country", "year", *shock_fields]].drop_duplicates(["country", "year"]),
        on=["country", "year"],
        how="left",
        validate="one_to_one",
    )
    country_panel.to_csv(path / "panel_country.csv", index=False)
    industry_panel.to_csv(path / "panel_industry.csv", index=False)
    teaching.build_teaching_panel(industry_panel, exposure).to_csv(path / "panel_teaching.csv", index=False)
    country_panel[
        [
            "country",
            "year",
            *regression_quality.REGRESSION_CONTROL_FIELDS,
        ]
    ].to_csv(path / "controls_country.csv", index=False)
    shock_panel.to_csv(path / "demo_trade_war_tariffs.csv", index=False)
    return {str(year): output_quality.write_output_qc(path, year, expected_years=years)[1] for year in years}


def _artifacts(path: Path, *, disclosure: bool = False):
    annual_by_year = {year: _checks(quality.QC_SCOPE_ICIO) for year in REPORT_YEARS}
    if disclosure:
        annual_by_year[2020][0].update({"warnings": ["需披露"], "severity": "disclosure"})
        factor = next(item for item in annual_by_year[2020] if item["name"] == "因子投入与派生指标定义域(VA/TLS)")
        factor.update({"passed": False, "warnings": ["需关注"], "severity": "warning"})
    controls = _checks(quality.QC_SCOPE_CONTROLS)
    shocks = _checks(quality.QC_SCOPE_SHOCKS)
    for year, checks in annual_by_year.items():
        (path / f"qc_{year}.json").write_text(json.dumps(checks, ensure_ascii=False), encoding="utf-8")
    (path / "qc_controls.json").write_text(json.dumps(controls, ensure_ascii=False), encoding="utf-8")
    (path / "qc_shocks.json").write_text(json.dumps(shocks, ensure_ascii=False), encoding="utf-8")
    output_years = _write_output_artifacts(path, REPORT_YEARS)
    regression_input_summary = regression_quality.write_regression_input_qc(path, expected_years=REPORT_YEARS)[1]
    source_panel = pd.read_csv(path / "panel_industry.csv")
    teaching_panel = pd.read_csv(path / "panel_teaching.csv")
    baseline = source_panel.loc[source_panel.year.eq(REPORT_YEARS[0]) & source_panel.country.ne("ROW")]

    def digest(filename: str) -> str:
        import hashlib

        return hashlib.sha256((path / filename).read_bytes()).hexdigest()

    metadata = {
        "release_id": "2" * 32,
        "years": REPORT_YEARS,
        "generated_at": "2026-08-13T00:00:00+00:00",
        "course_release": config.COURSE_RELEASE,
        "network_algorithm": "gephi-compatible-directed-unweighted-positive-v1",
        "data_sources": artifact_data_sources(config.RAW_DATA_DIR),
        "raw_dimensions": raw_dimensions_metadata(REPORT_YEARS, config.RAW_DATA_DIR),
        "qc_contract": quality.qc_contract_metadata(),
        "shock_contract": shock_catalog.shock_contract_metadata(),
        "qc": {
            "years": {
                str(year): quality.summarize_serialized_checks(checks) for year, checks in annual_by_year.items()
            },
            "controls": quality.summarize_serialized_checks(controls),
            "shocks": quality.summarize_serialized_checks(shocks),
        },
        "output_qc_contract": output_quality.output_qc_contract_metadata(),
        "output_qc": {"years": output_years},
        "regression_input_qc_contract": regression_quality.regression_input_qc_contract_metadata(),
        "regression_input_qc": regression_input_summary,
        "simulation_contract": {
            "version": teaching.VERSION,
            "seed": teaching.SEED,
            "parameters": teaching.simulation_parameters(),
            "model_snapshots": {name: teaching.model_snapshot(name) for name in teaching.BETAS},
            "variable_catalogs": {name: teaching.variable_catalog(name) for name in teaching.BETAS},
            "baseline_model_snapshots": teaching.baseline_snapshots(teaching.model_snapshot),
            "baseline_variable_catalogs": teaching.baseline_snapshots(teaching.variable_catalog),
            "source_bindings": {
                "release_panel": {"path": "panel_industry.csv", "sha256": digest("panel_industry.csv")},
                "exposure_files": [
                    {"path": f"export_exposure_{year}.csv", "sha256": digest(f"export_exposure_{year}.csv")}
                    for year in REPORT_YEARS
                ],
                "exposure_selection": "first release year; imposer=USA",
            },
            "source_filter_disclosure": {
                "source_baseline_rows": len(baseline),
                "published_entities": teaching_panel.entity_id.nunique(),
                "excluded_source_baseline_rows": len(baseline) - teaching_panel.entity_id.nunique(),
            },
            "disclaimer": teaching.DISCLAIMER,
        },
        "publication_policy": artifacts.publication_policy_metadata(),
    }
    metadata["integrity"] = artifacts.release_integrity_metadata(path, metadata["years"])
    artifacts.write_dataset_metadata(path, metadata)
    artifacts.clear_artifact_caches()


def _sign_run(run: dict) -> dict:
    """Migrate report fixtures to the current fixed teaching-model envelope.

    Individual tests may still vary result statuses and extra coefficients to exercise
    report rendering, but every persisted run must be a genuine current-course snapshot.
    """
    from scipy import stats
    from gvcsim.regression.design import RegressionDesign
    from gvcsim.regression.service import design_info

    outcome = run["design"]["outcome"]
    baseline = run["design"].get("baseline")
    run["design"] = design_info(RegressionDesign(outcome, teaching=True, baseline=baseline))
    run["model_snapshot"] = model_snapshot(outcome, baseline)
    run["variable_catalog"] = variable_catalog(outcome, baseline)
    coefs = run.get("result", {}).get("coefs")
    if (
        isinstance(coefs, list)
        and coefs
        and not any(isinstance(item, dict) and item.get("name") == X_COLUMN for item in coefs)
    ):
        # Preserve each test's numerical/report payload while giving it the actual
        # fixed model's sole estimand name instead of an obsolete DID term.
        coefs[0]["name"] = X_COLUMN
    if isinstance(coefs, list):
        run["result"]["coefs"] = [item for item in coefs if isinstance(item, dict) and item.get("name") == X_COLUMN]
        for coefficient in run["result"]["coefs"]:
            coefficient.setdefault("se", 0.1)
            coefficient.setdefault("t", float(coefficient["coef"]) / float(coefficient["se"]))
        # The course model (data v10) has X, L1.X and the exchange rate; the test's X estimate becomes the
        # cumulative relation (the report's headline), split 60/40 over X and L1.X, the exchange rate at 0.
        if run["result"]["coefs"]:
            base = run["result"]["coefs"][0]
            course = RegressionDesign(outcome, teaching=True, baseline=baseline)
            names = [*course.regressors, *course.controls]
            shares = {course.regressors[0]: 0.6, course.regressors[1]: 0.4}
            run["result"]["coefs"] = [
                {"name": name, "coef": float(base["coef"]) * shares.get(name, 0.0), "se": float(base["se"])}
                for name in names
            ]
            run["result"]["cumulative"] = {"name": "cumulative", "coef": float(base["coef"]), "se": float(base["se"])}
    result = run["result"]
    result.setdefault("n_entities", 2)
    result.setdefault("n_times", result["n_obs"])
    result.setdefault("n_clusters", 2)
    status = result.setdefault("status", "ok")
    stopped = status in {"insufficient", "invalid_design"}
    reasons = result.setdefault("status_reasons", ["测试诊断"] if stopped else [])
    support = result.setdefault(
        "support",
        {"status": status, "suppress_inference": stopped, "reasons": list(reasons)},
    )
    support.setdefault("status", status)
    support.setdefault("suppress_inference", stopped)
    support.setdefault("reasons", list(reasons))
    diagnostics = result.setdefault("diagnostics", {})
    diagnostics.setdefault("study_contract", "economics-v2")
    estimates = [
        *result.get("coefs", []),
        *([result["cumulative"]] if isinstance(result.get("cumulative"), dict) else []),
    ]
    for coefficient in estimates:
        if stopped:
            coefficient.update(t=coefficient["coef"] / coefficient["se"], p=None, ci_low=None, ci_high=None)
        else:
            beta, se = coefficient["coef"], coefficient["se"]
            critical = stats.t.ppf(0.975, result["n_clusters"] - 1)
            coefficient.update(
                t=beta / se,
                p=float(2 * stats.t.sf(abs(beta / se), result["n_clusters"] - 1)),
                ci_low=float(beta - critical * se),
                ci_high=float(beta + critical * se),
            )
    return run


def _ok_run(outcome: str, **design):
    payload = {
        "outcome": outcome,
        "equation": "y = policy + FE",
        "shock_type": "tariff",
        "method": "twfe_intensity",
        "depvar_label": {
            "trade": "出口中外国增加值份额",
            "production": "复杂 GVC生产份额",
            "length": "前向 GVC 段长度",
            "network": "生产网络介数中心性",
        }.get(outcome, outcome),
    }
    payload.update(design)
    # Every run records Y's standard deviation (the step 13–15 bars are in standard deviations).
    depvar_std = {"trade": 0.09, "production": 0.05, "length": 0.58, "network": 853.0}.get(outcome, 1.0)
    result = {"status": "ok", "n_obs": 4, "depvar_within_std": depvar_std, "coefs": [{"name": X_COLUMN, "coef": 0.0}]}
    return _sign_run({"design": payload, "result": result})


def _steps_two_to_five_reading(country: str, value: float, metric: str, unit: str) -> dict[str, object]:
    return {
        "entity": country,
        "country": country,
        "industry": "",
        "year": 2020,
        "value": value,
        "metric": metric,
        "unit": unit,
        "release": "ICIO-2023",
        "scope": "country",
        "source": "auto-indicator-comparison",
    }


def _complete():
    session = empty_session()
    session["steps"] = {str(step): make_record({"quiz": quizzes.correct_quiz(step)}) for step in GATE_STEPS}
    session["steps"]["1"]["data"]["observation"] = {
        "row": "CHN_D01T02",
        "column": "USA_D01T02",
        "value": 1.0,
        "year": 2020,
        "table": "intermediate",
    }
    for step in range(6, 10):
        session["steps"][str(step)]["data"]["compared"] = ["CHN", "USA"]
    # Steps 2–5 record one country's country-level reading, as the pages do.
    for step, metric, unit in (
        (2, "FVA_share", "%"),
        (3, "3b_VA_GVC_C_share", "%"),
        (4, "GVCPs", "无量纲"),
        (5, "weighted degree", "百万美元"),
    ):
        session["steps"][str(step)]["data"].update(
            {
                "year": 2020,
                "country": "CHN",
                "compared": ["CHN"],
                "metric": metric,
                "observations": [_steps_two_to_five_reading("CHN", 0.2, metric, unit)],
            }
        )
    for step, metric in ((6, "FVA_share"), (7, "3b_VA_GVC_C_share"), (8, "GVCPs")):
        session["steps"][str(step)]["data"]["observations"] = [
            {
                "entity": country,
                "country": country,
                "year": 2020,
                "value": value,
                "metric": metric,
                "unit": "比例",
                "release": "ICIO-2023",
                "scope": "country",
                "source": "explicit-indicator-comparison",
            }
            for country, value in (("CHN", 0.2), ("USA", 0.1))
        ]
    # Step 9 requires an explicitly saved two-country chart comparison.
    session["steps"]["9"]["data"]["observations"] = [
        {
            "entity": f"{country}·C26",
            "country": country,
            "industry": "C26",
            "year": 2020,
            "value": 12.5,
            "metric": "betweenesscentrality",
            "unit": "未归一化介数",
            "release": "ICIO-2023",
            "scope": "country-industry",
            "source": "explicit-network-ranking",
        }
        for country in ("CHN", "USA")
    ]
    session["steps"]["10"]["data"].update(
        {
            "teaching_country": "CHN",
            "teaching_year": 2019,
            "viewed_teaching_panel": True,
            "teaching_panel_version": TEACHING_VERSION,
            "teaching_observation": {
                "country": "CHN",
                "industry": "s1",
                "year": 2019,
                "teaching_export_share_w": 0.2,
                "teaching_tariff_rate_tau": 0.1,
                "teaching_tariff_exposure": 0.02,
                "version": TEACHING_VERSION,
            },
        }
    )
    session["steps"]["11"]["data"]["run"] = _ok_run("trade")
    session["steps"]["12"]["data"]["run"] = _ok_run("production")
    session["steps"]["13"]["data"]["run"] = _ok_run("length")
    session["steps"]["14"]["data"]["run"] = _ok_run("network")
    session["steps"]["15"] = make_record(
        {
            "research_question": "关税冲击是否改变出口中的外国增加值份额？",
            "evidence_interpretation": "我将描述性比较与保存的回归点估计、置信区间一起解读，只把它们视为当前设定下的证据而非自动的因果证明。",
            "limitations": "冲击是教学编码，平行趋势和无同期混杂未被证明，而且行业可能受到同一国家冲击与网络外溢。",
        }
    )
    return session


def test_report_statements_are_associations_with_their_number():
    """A direction supports an association across country×industry records, not a change in Y itself."""
    falling = {"coef": -0.4, "ci_low": -0.6, "ci_high": -0.2}
    evidence, copy = teaching_report._evidence_reading("production", falling, False, {})
    assert evidence == "方向明确：X 越高，Y 越低"
    assert (
        copy
        == "扣掉各国家×行业自身的平均水平和每年的共同变化、并控制同期的汇率变动、GDP 对数和贸易开放度后，若关税暴露 X 持续高 1 个百分点，从第二年起，复杂 GVC 生产份额平均低 0.40 个百分点（当期＋滞后合计的条件关联）。"
    )
    assert "模拟" not in copy and "真实" not in copy and "下降" not in copy
    assert re.search(r"与.*(?:扩张|收缩)一致", copy) is None
    # A length reads in length units per percentage point of X (the raw coefficient is 100 times larger).
    _evidence, length = teaching_report._evidence_reading(
        "length", {"coef": -1.8186, "ci_low": -1.9, "ci_high": -1.7}, False, {}
    )
    assert (
        length
        == "扣掉各国家×行业自身的平均水平和每年的共同变化、并控制同期的汇率变动、GDP 对数和贸易开放度后，若关税暴露 X 持续高 1 个百分点，从第二年起，前向 GVC 段长度平均短 0.0182 个长度单位（当期＋滞后合计的条件关联）。"
    )
    _evidence, network = teaching_report._evidence_reading(
        "network", {"coef": 3969.9979, "ci_low": 3000.0, "ci_high": 4900.0}, False, {}
    )
    assert network.endswith("加权总度平均高 39.70 个模拟分数单位（当期＋滞后合计的条件关联）。")
    assert teaching_report._evidence_reading("trade", {"coef": -0.1, "ci_low": -0.3, "ci_high": 0.1}, False, {})[0] == (
        "方向不确定"
    )


def test_gate_requires_quizzes_key_operations_run_and_reflection(monkeypatch):
    blocked = check_gate(empty_session())
    assert set(GATE_STEPS) <= {item["step"] for item in blocked}
    assert any(item["step"] == 1 and "自动记录一个单元格" in "".join(item["missing"]) for item in blocked)
    # Steps 2–5 record automatically from the country being viewed; no save button is named.
    assert all(
        any(item["step"] == step and "自动记录" in "".join(item["missing"]) for item in blocked) for step in range(2, 6)
    )
    assert not any("保存两国同年比较" in "".join(item["missing"]) for item in blocked)
    assert all(
        any(item["step"] == step and "读数完整的图表" in "".join(item["missing"]) for item in blocked)
        for step in range(6, 9)
    )
    # Step 9 requires a country comparison *and* an industry observation, so its
    # message names both actions instead of the steps 6-8 wording.
    assert any(item["step"] == 9 and "行业历年变化或行业排名" in "".join(item["missing"]) for item in blocked)
    assert any(item["step"] == 9 and "把这张图记为本步报告材料" in "".join(item["missing"]) for item in blocked)
    assert not any(6 <= item["step"] <= 9 and "自动记录" in "".join(item["missing"]) for item in blocked)
    assert any(item["step"] == 6 and "对比国家" in "".join(item["missing"]) for item in blocked)
    assert any(item["step"] == 11 and "计算贸易流回归" in "".join(item["missing"]) for item in blocked)
    assert any(item["step"] == 14 and "计算网络回归" in "".join(item["missing"]) for item in blocked)
    assert any(item["step"] == 15 and "你的分析" in item["title"] for item in blocked)
    assert len(blocked) == len({item["step"] for item in blocked})
    by_step = {item["step"]: item for item in blocked}
    assert "理解题" in "".join(by_step[1]["missing"])
    assert "自动记录一个单元格" in "".join(by_step[1]["missing"])
    assert "理解题" in "".join(by_step[6]["missing"])
    assert "对比国家" in "".join(by_step[6]["missing"])
    assert "理解题" in "".join(by_step[12]["missing"])
    assert "计算生产回归" in "".join(by_step[12]["missing"])
    assert "等数据加载完" in "".join(by_step[10]["missing"])
    assert check_gate(_complete()) == []
    missing_one = _complete()
    del missing_one["steps"]["14"]["data"]["run"]
    blocked_one = check_gate(missing_one)
    assert any(item["step"] == 14 and "计算网络回归" in "".join(item["missing"]) for item in blocked_one)
    with pytest.raises(ReportGateError):
        build(empty_session(), "同学")


def _economy_readings(
    countries, *, metric="FVA_share", years=(2020,), industry="", source="explicit-indicator-comparison"
):
    return [
        {
            "entity": f"{country}·{industry}" if industry else country,
            "country": country,
            **({"industry": industry} if industry else {}),
            "year": year,
            "value": 0.1 * (index + 1) + (year - 2019) / 100,
            "metric": metric,
            "unit": "%",
            "release": "ICIO-2023",
            "scope": "country-industry" if industry else "country",
            "source": source,
        }
        for index, country in enumerate(countries)
        for year in years
    ]


@pytest.mark.parametrize("countries", [["CHN"], ["CHN", "USA", "DEU"], ["CHN", "USA", "DEU", "JPN", "KOR"]])
def test_steps_six_to_eight_accept_one_to_five_economies(countries):
    """Material is one reproducible chart: a single economy with the global reference, or up to five."""
    session = _complete()
    data = session["steps"]["6"]["data"]
    data["compared"] = countries
    data["observations"] = _economy_readings(countries)
    assert not any(item["step"] == 6 for item in check_material_gate(session))
    data["observations"] = _economy_readings(countries, years=(2019, 2020), source="explicit-indicator-trend")
    assert not any(item["step"] == 6 for item in check_material_gate(session))
    # Every economy must carry the same years: dropping one year for the last economy breaks the chart.
    data["observations"] = [
        item for item in data["observations"] if not (item["country"] == countries[-1] and item["year"] == 2019)
    ]
    assert any(item["step"] == 6 for item in check_material_gate(session))


@pytest.mark.parametrize(
    "countries",
    [[], ["CHN", "CHN"], ["CHN", "ROW"], ["CHN", "USA", "DEU", "JPN", "KOR", "FRA"]],
)
def test_steps_six_to_eight_reject_invalid_entity_lists(countries):
    session = _complete()
    data = session["steps"]["6"]["data"]
    data["compared"] = countries
    data["observations"] = _economy_readings(list(dict.fromkeys(countries)))
    assert any(item["step"] == 6 for item in check_material_gate(session))


def test_single_economy_material_needs_the_global_reference():
    """One economy alone is only a chart when the global reference exists, i.e. at country scope."""
    session = _complete()
    data = session["steps"]["6"]["data"]
    data["compared"] = ["CHN"]
    data["observations"] = _economy_readings(["CHN"], industry="C26")
    assert any(item["step"] == 6 for item in check_material_gate(session))
    data["compared"] = ["CHN", "USA"]
    data["observations"] = _economy_readings(["CHN", "USA"], industry="C26")
    assert not any(item["step"] == 6 for item in check_material_gate(session))


@pytest.mark.parametrize("countries", [["CHN"], ["CHN", "USA", "DEU"]])
def test_step_nine_accepts_one_to_five_economies(countries):
    session = _complete()
    data = session["steps"]["9"]["data"]
    data["compared"] = countries
    data["observations"] = [
        dict(item, country=country, entity=f"{country}·C26", value=float(index + 1))
        for index, country in enumerate(countries)
        for item in data["observations"][:1]
    ]
    assert not any(item["step"] == 9 for item in check_material_gate(session))
    text = "\n".join(_experiment_sections(session))
    section = text.split("### 步骤 9", 1)[1]
    assert all(f"{country_label(country)} · C26 计算机电子光学" in section for country in countries)


def test_report_draws_one_series_per_saved_economy():
    session = _complete()
    data = session["steps"]["6"]["data"]
    data["compared"] = ["CHN", "USA", "DEU"]
    data["observations"] = _economy_readings(
        ["CHN", "USA", "DEU"], years=(2019, 2020), source="explicit-indicator-trend"
    )
    from gvcsim import report_observed

    text = "\n".join(report_observed._observed_evidence_section(session))
    section = text.split("### 步骤 6", 1)[1].split("### 步骤 7", 1)[0]
    chart = json.loads(section.split("```gvcsim-chart\n", 1)[1].split("\n```", 1)[0])
    assert [series["label"] for series in chart["series"] if not series.get("reference")] == [
        "CHN 中国",
        "USA 美国",
        "DEU 德国",
    ]
    assert "两国" not in section
    assert "学生选定的比较：CHN 中国、USA 美国、DEU 德国" in "\n".join(_experiment_sections(session))
    data["compared"] = ["CHN"]
    data["observations"] = _economy_readings(["CHN"], years=(2019, 2020), source="explicit-indicator-trend")
    text = "\n".join(_experiment_sections(session))
    assert "学生选定的国家：CHN 中国" in text


def test_step_seven_accepts_the_backward_composition_set():
    """Step 7 reads the four production activities from the SVA side or the FGY side."""
    from gvcsim import report_observed

    session = _complete()
    data = session["steps"]["7"]["data"]
    parts = {"1_FGY_D": 40, "2_FGY_RT": 30, "3a_FGY_GVC_S": 20, "3b_FGY_GVC_C": 10, "FGY": 100}
    data["observations"] = [
        {
            "entity": country,
            "country": country,
            "year": 2020,
            "value": float(value) * (index + 1),
            "metric": metric,
            "unit": "百万美元",
            "release": "ICIO-2023",
            "scope": "country",
            "source": "explicit-indicator-composition",
        }
        for index, country in enumerate(("CHN", "USA"))
        for metric, value in parts.items()
    ]
    assert not any(item["step"] == 7 for item in check_material_gate(session))
    section = "\n".join(report_observed._observed_evidence_section(session)).split("### 步骤 7", 1)[1]
    assert "最终品内含全球增加值构成" in section
    assert "占最终品内含全球增加值的百分比（%）" in section
    assert "不含产品税减补贴 TLS，不是最终品总值" in section
    # Mixing the two sides is not a composition the page can draw.
    data["observations"][0]["metric"] = "1_VA_D"
    assert any(item["step"] == 7 for item in check_material_gate(session))


def test_steps_six_to_eight_require_explicit_complete_material():
    session = _complete()
    for source in (None, "automatic-representative"):
        session["steps"]["6"]["data"]["observations"][0]["source"] = source
        assert any(item["step"] == 6 for item in check_material_gate(session))


def test_indicator_report_formats_percentages_without_changing_saved_values():
    session = _complete()
    data = session["steps"]["6"]["data"]
    data.update(year=1999, chart="unrelated-browse", drill="DEU", metric="wrong-level-metric")
    for item in data["observations"]:
        item.update(metric="FVA_share", unit="%", value=0.237)
    text = "\n".join(_experiment_sections(session))
    section = text.split("### 步骤 6", 1)[1].split("### 步骤 7", 1)[0]
    assert "| 外国增加值项占比 | % | 23.700 |" in section
    assert "| CHN 中国 | 2020 |" in section
    assert "wrong-level-metric" not in section
    assert "unrelated-browse" not in section
    assert "1999" not in section
    assert data["observations"][0]["value"] == 0.237


def test_table_comparison_report_formats_saved_ratio_as_a_percentage():
    session = _complete()

    text = "\n".join(_experiment_sections(session))
    section = text.split("### 步骤 2", 1)[1].split("### 步骤 3", 1)[0]

    assert "| CHN 中国 | 2020 | 外国增加值项占比 | % | 20.000 |" in section
    assert "| % | 0.2 |" not in section


def test_indicator_trend_requires_two_common_years_per_metric():
    session = _complete()
    data = session["steps"]["6"]["data"]
    data["observations"] = [
        dict(item, source="explicit-indicator-trend", year=year, value=float(year))
        for item in data["observations"]
        for year in (2019, 2020)
    ]
    assert not any(item["step"] == 6 for item in check_material_gate(session))
    data["observations"] = [
        item for item in data["observations"] if not (item["country"] == "USA" and item["year"] == 2019)
    ]
    assert any(item["step"] == 6 for item in check_material_gate(session))


def test_steps_two_to_five_table_prints_the_reading_as_the_step_does():
    """The 快照 table row reads as the sentence above it and the step's own table (formatMetric): a tiny flow is
    "<0.001", not 0.000; a share and an index keep toFixed's digits (12.345, 1.000), not toLocaleString's (12.346,
    1.001), which the steps 6–9 rows use."""
    session = _complete()
    session["steps"]["2"]["data"]["observations"][0]["value"] = 0.123455
    session["steps"]["4"]["data"]["observations"][0]["value"] = 1.0005
    session["steps"]["5"]["data"]["observations"][0]["value"] = 0.0002
    sections = "\n".join(_experiment_sections(session)).split("### 步骤 ")
    step = {part[:2].strip(): part for part in sections if part[:2] in ("2 ", "4 ", "5 ")}
    assert "外国增加值项占比 12.345%" in step["2"] and "| % | 12.345 |" in step["2"]
    # The position index's unit is printed in words students know, as the pages show it.
    assert "后向 GVC 段） 1.000" in step["4"] and "| 比值，无单位 | 1.000 |" in step["4"]
    assert "无量纲" not in step["4"]
    assert "加权总度 <0.001 百万美元" in step["5"] and "| 百万美元 | <0.001 |" in step["5"]


def test_steps_six_to_eight_bar_readings_keep_the_card_precision(monkeypatch):
    """Steps 6–8 reading cards (textNumber) print an amount from 1 to 10 with three decimals; step 9's ranking
    table (indicatorNumber) rounds it to whole millions."""
    # No real reference files: each branch below is chosen by the patched references alone.
    monkeypatch.setattr(report_observed, "country_reference", lambda *args, **kwargs: None)
    monkeypatch.setattr(report_observed, "industry_reference", lambda *args, **kwargs: [])
    session = _complete()
    for item, value in zip(session["steps"]["6"]["data"]["observations"], (3.832, 120.4)):
        item.update(metric="gross_exports", unit="百万美元", value=value)
    section = "\n".join(report_observed._observed_evidence_section(session)).split("### 步骤 6", 1)[1]
    reading = next(line for line in section.splitlines() if line.startswith("- 自动读图"))
    assert "（120）" in reading and "（3.832）" in reading
    # With the global median (comparisonCards), the readings and the median keep the same precision.
    monkeypatch.setattr(
        report_observed, "country_reference", lambda *args, **kwargs: {"n": 76, "median": 5.5, "ranks": {}, "ties": {}}
    )
    section = "\n".join(report_observed._observed_evidence_section(session)).split("### 步骤 6", 1)[1]
    reading = next(line for line in section.splitlines() if line.startswith("- 自动读图"))
    assert "3.832" in reading and "120" in reading and "全球中位数 5.500" in reading
    data = session["steps"]["9"]["data"]
    base = data["observations"][0]
    data["observations"] = [
        {
            **base,
            "country": country,
            "entity": f"{country}·C27",
            "industry": "C27",
            "year": 2020,
            "value": value,
            "metric": "weighted degree",
            "unit": "百万美元",
            "source": "explicit-network-ranking",
        }
        for country, value in (("CHN", 3.832), ("USA", 120.4))
    ]
    section = "\n".join(report_observed._observed_evidence_section(session)).split("### 步骤 9", 1)[1]
    reading = next(line for line in section.splitlines() if line.startswith("- 自动读图"))
    assert "（120）" in reading and "（4）" in reading


def test_composition_reading_says_the_part_medians_need_not_add_up_to_100(monkeypatch):
    """Round 27: each part's global median is taken on its own (step 7's four sum to 100.87%)."""
    session = _complete()
    data = session["steps"]["6"]["data"]
    components = {"DVAex": 50, "DVArt": 5, "DDC": 3, "FVA": 20, "FDC": 4, "taxsub": -2, "gross_exports": 80}
    data["observations"] = [
        dict(item, metric=metric, value=value, unit="百万美元", source="explicit-indicator-composition")
        for item in data["observations"]
        for metric, value in components.items()
    ]
    monkeypatch.setattr(
        report_observed, "country_reference", lambda *args, **kwargs: {"n": 76, "median": 0.2, "ranks": {}, "ties": {}}
    )
    section = "\n".join(report_observed._observed_evidence_section(session)).split("### 步骤 6", 1)[1]
    reading = next(line for line in section.splitlines() if line.startswith("- 自动读图"))
    assert "各项的全球中位数分别计算，相加不一定等于 100%。这是描述性比较。" in reading


def test_composition_requires_all_trade_components_and_reports_each_reading(tmp_path, monkeypatch):
    if not config.PROCESSED_DIR.exists():
        _artifacts(tmp_path)
        monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    session = _complete()
    data = session["steps"]["6"]["data"]
    base = data["observations"]
    components = {"DVAex": 50, "DVArt": 5, "DDC": 3, "FVA": 20, "FDC": 4, "taxsub": -2, "gross_exports": 80}
    data["observations"] = [
        dict(item, metric=metric, value=value, unit="百万美元", source="explicit-indicator-composition")
        for item in base
        for metric, value in components.items()
    ]
    assert not any(item["step"] == 6 for item in check_material_gate(session))
    text = "\n".join(_experiment_sections(session))
    assert "| 产品税减补贴 | 百万美元 | -2 |" in text
    chart = teaching_report._observed_chart(data, 6, data["observations"])
    # Global-median bars are added when country data is available; the saved countries' bars are fixed.
    # Median bars are flagged as references so the report draws them grey, not as a third country.
    assert any(item.get("reference") for item in chart["items"])
    assert all(bool(item.get("reference")) == item["group"].startswith("全球中位数") for item in chart["items"])
    chart = {**chart, "items": [item for item in chart["items"] if not item.get("reference")]}
    assert len(chart["items"]) == 12
    # Like the page, the single-year composition shows each part as a share of gross exports.
    assert {(item["group"], item["label"]) for item in chart["items"]} == {
        (label, teaching_report._STUDENT_METRIC_LABELS[metric])
        for label in ("CHN 中国", "USA 美国")
        for metric in components
        if metric != "gross_exports"
    }
    assert {item["value"] for item in chart["items"]} == {
        value / 80 * 100 for metric, value in components.items() if metric != "gross_exports"
    }
    assert chart["y_label"] == "占总出口的百分比（%）"
    assert "总出口构成（各项占比）" in chart["title"]
    # Omitting the same component for both countries is paired, but incomplete.
    data["observations"] = [item for item in data["observations"] if item["metric"] != "taxsub"]
    assert any(item["step"] == 6 for item in check_material_gate(session))


def test_composition_evolution_generates_each_component_as_a_two_country_trend():
    session = _complete()
    data = session["steps"]["6"]["data"]
    components = {"DVAex": 50, "DVArt": 5, "DDC": 3, "FVA": 20, "FDC": 4, "taxsub": -2, "gross_exports": 80}
    data["indicator_selection"] = {"view": "evolution", "metric": "FVA_share"}
    data["observations"] = [
        dict(
            item,
            metric=metric,
            value=value + year - 2019,
            year=year,
            unit="百万美元",
            source="explicit-indicator-trend",
        )
        for item in data["observations"]
        for year in (2019, 2020)
        for metric, value in components.items()
    ]

    charts = teaching_report._observed_charts(data, 6, data["observations"])

    # One chart per part (total excluded); lines are that part's share of gross exports, as on the page.
    assert len(charts) == 6
    countries = [[series for series in chart["series"] if not series.get("reference")] for chart in charts]
    assert all(chart["type"] == "line" for chart in charts)
    assert all(
        {series["label"] for series in chart_countries} == {"CHN 中国", "USA 美国"} for chart_countries in countries
    )
    assert all("构成演变" in chart["title"] and chart["y_label"] == "占总出口的百分比（%）" for chart in charts)
    fva = next(chart for chart in charts if "构成演变 · 外国增加值占总出口" in chart["title"])
    assert fva["series"][0]["points"] == [
        {"label": "2019", "value": 20 / 80 * 100},
        {"label": "2020", "value": 21 / 81 * 100},
    ]


@pytest.mark.parametrize("step", [6, 9])
def test_report_ranking_extrema_use_all_saved_industries(step):
    session = _complete()
    data = session["steps"][str(step)]["data"]
    data["observations"] = [
        dict(
            item,
            industry=f"S{industry}",
            entity=f"{item['country']}·S{industry}",
            scope="country-industry",
            value=0 if industry == 8 else (0.99 if industry == 7 and item["country"] == "USA" else 0.2),
            unit="%",
        )
        for industry in range(9)
        for item in data["observations"]
    ]
    assert not any(item["step"] == step for item in check_material_gate(session))
    section = "\n".join(report_observed._observed_evidence_section(session)).split(f"### 步骤 {step}", 1)[1]
    section = section.split("### 步骤", 1)[0]
    assert "最高为 USA 美国 · S7（99.000%）" in section
    assert "最低为 CHN 中国 · S8、USA 美国 · S8（0%）" in section
    # All 18 readings fit; bars are coloured by country and grouped under one industry label.
    assert "条读数" not in section.split("```gvcsim-chart", 1)[0]
    chart = json.loads(section.split("```gvcsim-chart\n", 1)[1].split("\n```", 1)[0])
    assert len(chart["items"]) == 18
    assert {item["group"] for item in chart["items"]} == {"CHN 中国", "USA 美国"}
    # The 行业排名 view is a ranking ordered by country A, not a two-country comparison.
    assert "行业排名（按 CHN 中国 降序）" in chart["title"]


def test_report_directions_retains_both_length_metrics_and_their_readouts():
    session = _complete()
    data = session["steps"]["8"]["data"]
    data["indicator_selection"] = {"view": "directions", "metric": "PLv_GVC"}
    data["observations"] = [
        dict(
            item,
            metric=metric,
            value=value + (year - 2016) / 10,
            year=year,
            unit="长度单位",
            source="explicit-indicator-trend",
        )
        for item in data["observations"]
        for year in range(2016, 2021)
        for metric, value in (("PLv_GVC", 4), ("PLy_GVC", 5))
    ]
    assert not any(item["step"] == 8 for item in check_material_gate(session))
    charts = teaching_report._observed_charts(data, 8, data["observations"])
    assert len(charts) == 2
    # Country series only; a global-median series is added when country data is available.
    assert (
        sum(len(series["points"]) for chart in charts for series in chart["series"] if not series.get("reference"))
        == 20
    )
    section = "\n".join(report_observed._observed_evidence_section(session)).split("### 步骤 8", 1)[1]
    section = section.split("### 步骤 9", 1)[0]
    assert "前向 GVC 段长度" in section and "后向 GVC 段长度" in section
    assert "前后向" in section and "构成演变" not in section
    assert section.count("自动读图") == 2
    assert "2016 年 5.000 变为 2020 年 5.400" in section


def test_material_gate_is_independent_of_unfinished_quizzes():
    session = _complete()
    for step in range(1, 15):
        del session["steps"][str(step)]["data"]["quiz"]

    assert check_material_gate(session) == []
    assert {item["step"] for item in check_gate(session)} == set(range(1, 15))


def test_steps_two_to_five_record_one_country():
    """Steps 2–5 record the selected country's country-level reading automatically; no comparison country."""
    session = _complete()
    assert check_material_gate(session) == []

    # The student picked the country; the reading was recorded for it, read as one phrase. "系统自动记录的国家"
    # read as if the system had chosen the country.
    sections = "\n".join(_experiment_sections(session)).split("### 步骤 ")
    step_two = next(part for part in sections if part.startswith("2 "))
    assert "- 记录的国家：CHN 中国" in step_two
    assert "系统自动记录的国家" not in "\n".join(sections)
    assert "记录的读数：2020 年 CHN 中国 外国增加值项占比 20.000%" in step_two
    assert "| CHN 中国 | 2020 | 外国增加值项占比 | % | 20.000 |" in step_two
    assert "数值为国家级代表指标：页面可按国家×行业浏览" in step_two
    step_four = next(part for part in sections if part.startswith("4 "))
    assert "记录的读数：2020 年 CHN 中国 GVC 位置指数" in step_four
    step_five = next(part for part in sections if part.startswith("5 "))
    assert "记录的读数：2020 年 CHN 中国 加权总度 0.200 百万美元" in step_five
    for part in sections:
        if part[:2] in ("2 ", "3 ", "4 ", "5 "):
            assert not any(word in part for word in ("对比国家", "两国", "并排比较", "比较对象"))

    # Material the student recorded on request after submitting is their choice, not an automatic record;
    # the same holds for the chart material of steps 6-8.
    for step in (3, 6):
        session["steps"][str(step)]["data"]["material_chosen"] = True
    sections = "\n".join(_experiment_sections(session)).split("### 步骤 ")
    step_three = next(part for part in sections if part.startswith("3 "))
    assert "学生选定的国家：CHN 中国" in step_three and "系统自动记录" not in step_three
    step_six = next(part for part in sections if part.startswith("6 "))
    assert "记录的图表材料（学生选定的完整图表" in step_six and "自动记录" not in step_six
    # Steps 6–9 record a chart only when asked: the report never calls it automatic.
    step_seven = next(part for part in sections if part.startswith("7 "))
    assert "记录的图表材料（学生选定的完整图表" in step_seven and "自动记录" not in step_seven

    missing = _complete()
    missing["steps"]["2"]["data"]["observations"] = []
    message = "".join(next(item["missing"] for item in check_material_gate(missing) if item["step"] == 2))
    assert "动手拆解" in message and "所选国家" in message
    assert "两国" not in message and "保存两国同年比较" not in message


def _invalid_steps_two_to_five(case: str) -> dict:
    session = _complete()
    data = session["steps"]["2"]["data"]
    reading = data["observations"][0]
    if case == "row":
        data["compared"] = ["ROW"]
        reading.update(entity="ROW", country="ROW")
    elif case == "empty":
        data["observations"] = []
    elif case == "no-compared":
        data["compared"] = []
    elif case == "industry-scope":
        reading["scope"] = "country-industry"
    elif case == "chart-source":
        reading["source"] = "explicit-indicator-comparison"
    elif case == "no-source":
        reading.pop("source")
    elif case == "other-country":
        data["compared"] = ["USA"]
    elif case == "non-finite":
        reading["value"] = float("nan")
    elif case == "metric-mismatch":
        data["metric"] = "DVAex_share"
    elif case == "three-countries":
        data["compared"] = ["CHN", "USA", "DEU"]
        data["observations"] = [{**reading, "entity": code, "country": code} for code in ("CHN", "USA", "DEU")]
    elif case == "two-countries":
        data["compared"] = ["CHN", "USA"]
        data["observations"] = [reading, {**reading, "entity": "USA", "country": "USA"}]
    elif case == "duplicate-country":
        data["compared"] = ["CHN", "CHN"]
        data["observations"] = [reading, dict(reading)]
    return session


@pytest.mark.parametrize(
    "case",
    [
        "row",
        "empty",
        "no-compared",
        "industry-scope",
        "chart-source",
        "no-source",
        "other-country",
        "non-finite",
        "metric-mismatch",
        "two-countries",
        "three-countries",
        "duplicate-country",
    ],
)
def test_steps_two_to_five_reject_invalid_material(case):
    assert [item["step"] for item in check_material_gate(_invalid_steps_two_to_five(case))] == [2]


def test_step_nine_requires_both_a_comparison_and_an_industry_observation():
    """Step 9 asks for a country comparison *and* an industry betweenness observation."""
    assert check_material_gate(_complete()) == []

    # A carried-over country comparison alone must no longer satisfy step 9.
    comparison_only = _complete()
    comparison_only["steps"]["9"]["data"]["observations"] = []
    blocked = [item for item in check_material_gate(comparison_only) if item["step"] == 9]
    assert len(blocked) == 1
    # The message must describe what the student actually does (no save button any more).
    assert "把这张图记为本步报告材料" in "".join(blocked[0]["missing"])
    assert any(item["step"] == 9 for item in check_gate(comparison_only))

    # The comparison is still required alongside the observation.
    observation_only = _complete()
    observation_only["steps"]["9"]["data"]["compared"] = []
    message = "".join(next(item["missing"] for item in check_material_gate(observation_only) if item["step"] == 9))
    assert "把这张图记为本步报告材料" in message
    assert "历年变化或行业排名" in message
    assert "网络图中的节点" not in message


@pytest.mark.parametrize("source", [None, "explicit-heat-row"])
def test_step_nine_rejects_old_material(source):
    session = _complete()
    for item in session["steps"]["9"]["data"]["observations"]:
        item["source"] = source
    assert any(item["step"] == 9 for item in check_material_gate(session))
    assert "### 步骤 9" not in "\n".join(_experiment_sections(session))


def test_report_labels_step_nine_observation_without_a_step_level_metric(tmp_path, monkeypatch):
    """The observation carries its own metric; the report must name it, not print “—”."""
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    session = _complete()
    session["steps"]["9"]["data"].pop("metric", None)

    report = build(session, "同学")

    assert "记录的代表指标：介数" in report.markdown
    assert "记录的代表指标：—" not in report.markdown


@pytest.mark.parametrize(
    ("metric", "unit", "label"),
    [
        ("betweenesscentrality", "未归一化介数", "介数"),
        ("weighted indegree", "百万美元", "加权入度"),
        ("closnesscentrality", "无量纲", "接近中心性"),
    ],
)
def test_report_preserves_two_country_industry_trend_years(tmp_path, monkeypatch, metric, unit, label):
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    session = _complete()
    data = session["steps"]["9"]["data"]
    data["compared"] = ["CHN", "USA"]
    data.update(year=2019, chart="network", drill="DEU")
    data["metric"] = metric
    data["observations"] = [
        {
            "entity": f"{country}·C26",
            "country": country,
            "industry": "C26",
            "year": year,
            "value": value,
            "metric": metric,
            "unit": unit,
            "release": "ICIO-2023",
            "scope": "country-industry",
            "source": "explicit-network-trend",
        }
        for country, year, value in [("CHN", 2016, 31), ("CHN", 2020, 44), ("USA", 2016, 9), ("USA", 2020, 7)]
    ]
    assert check_material_gate(session) == []
    markdown = build(session, "同学").markdown
    section = markdown.split("### 步骤 9", 1)[1].split("### 步骤 10", 1)[0]
    assert "保存的视图" not in section
    assert "DEU" not in section
    assert f"记录的代表指标：{label}" in markdown
    # A ratio's unit reads 比值，无单位 (the saved readings keep 无量纲).
    shown_unit = "比值，无单位" if unit == "无量纲" else unit
    assert f"记录方式：历年趋势；单位：{shown_unit}" in markdown
    assert "无量纲" not in markdown
    # Step 9's ratios are network metrics (counted on connections), not the position index the same data unit names
    # in step 8; amounts get the price sentence instead.
    assert "本节为位置指数" not in markdown
    if unit != "百万美元":
        assert "本节为只看连接、不看金额的网络指标" in markdown
    assert '"type":"line"' in markdown
    assert '"label":"CHN 中国","points":[{"label":"2016","value":31.0},{"label":"2020","value":44.0}]' in markdown
    assert "C26 计算机电子光学" in section
    # Amounts and (unnormalised) betweenness read as whole numbers, as on the page; other units keep three decimals.
    whole = unit in ("百万美元", "未归一化介数")
    change = "+13 百万美元" if unit == "百万美元" else "+13" if whole else "+13.000"
    start, end = ("31", "44") if whole else ("31.000", "44.000")
    assert f"CHN 中国 从 2016 年 {start} 变为 2020 年 {end}（{change}）" in markdown
    for expected in (
        f"| CHN 中国 · C26 计算机电子光学 | 2016 | {label}",
        f"| CHN 中国 · C26 计算机电子光学 | 2020 | {label}",
        f"| USA 美国 · C26 计算机电子光学 | 2016 | {label}",
        f"| USA 美国 · C26 计算机电子光学 | 2020 | {label}",
    ):
        assert expected in markdown


def test_report_labels_step_five_network_metric_like_the_step_does(tmp_path, monkeypatch):
    """Step 5's metric must use its taught label, not the raw field key."""
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    session = _complete()

    report = build(session, "同学")

    assert "记录的读数：2020 年 CHN 中国 加权总度" in report.markdown
    assert "weighted degree" not in report.markdown.split("### 步骤 5", 1)[1].split("### 步骤 6", 1)[0]


def test_material_gate_requires_complete_current_teaching_panel_snapshot():
    session = _complete()
    session["steps"]["10"]["data"]["viewed_teaching_panel"] = False

    blocked = check_material_gate(session)

    assert len(blocked) == 1
    assert blocked[0]["step"] == 10
    assert "等数据加载完" in "".join(blocked[0]["missing"])


def test_material_gate_rejects_legacy_teaching_panel_version():
    session = _complete()
    session["steps"]["10"]["data"]["teaching_panel_version"] = "legacy-shock-catalog"
    blocked = next(item for item in check_material_gate(session) if item["step"] == 10)
    message = "".join(blocked["missing"])
    # Reopening the step re-records the current version; the student never sees the version id.
    assert "等数据加载完" in message and TEACHING_VERSION not in message


def test_material_gate_rejects_an_unverifiable_teaching_exposure():
    session = _complete()
    session["steps"]["10"]["data"]["teaching_observation"]["teaching_tariff_exposure"] = 0.99

    blocked = check_material_gate(session)

    assert any(item["step"] == 10 for item in blocked)


@pytest.mark.parametrize("step", range(1, 11))
def test_material_gate_blocks_legacy_readings_outside_finite_float_range(step):
    session = _complete()
    data = session["steps"][str(step)]["data"]
    if step == 1:
        data["observation"]["value"] = 10**400
    elif step == 10:
        data["teaching_observation"]["teaching_export_share_w"] = 10**400
    else:
        data["observations"][0]["value"] = 10**400

    assert [item["step"] for item in check_material_gate(session)] == [step]


def test_report_prints_automatically_saved_teaching_row(tmp_path, monkeypatch):
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)

    markdown = build(_complete(), "同学").markdown

    assert "换算用的例子：CHN 中国 · s1 · 2019" in markdown
    assert "w = 20.00%；τ = 10%；X = w × τ = 2.00 个百分点" in markdown
    # Each reference links its title, so it is announced by name rather than by its URL.
    references = markdown.split("## 方法参考文献", 1)[1].split("\n\n", 2)[1].splitlines()
    assert len(references) == 10
    assert references[0] == (
        "1. Yamano et al. (2023), [*Development of the OECD Inter-Country Input-Output Database 2023*]"
        "(https://doi.org/10.1787/5a5d0665-en)"
    )
    assert references[7] == (
        "8. Gephi 项目讨论 #2145：[*特征向量中心性的实现说明*](https://github.com/gephi/gephi/issues/2145)"
    )
    # Every work names its year, and nothing follows the link that the printed address would collide with.
    assert all(re.search(r"\(\d{4}\), (NBER w\d+, )?\[|#2145：\[", line) for line in references)
    assert all(line.endswith(")") for line in references)
    assert all(re.search(r"\]\(https://[^)\s]+\)", line) and ", https://" not in line for line in references)
    # The section is named after the step; the data version is provenance, not body text.
    step_ten = markdown.split("### 步骤 10 · 认识关税暴露 X", 1)[1].split("###", 1)[0]
    assert TEACHING_VERSION not in step_ten
    assert markdown.index("## 真实指标比较") < markdown.index("## 关键证据摘要")
    charts = [json.loads(block.split("\n```", 1)[0]) for block in markdown.split("```gvcsim-chart\n")[1:]]
    assert [chart["type"] for chart in charts].count("diverging-bar") == 5
    assert len(charts) == 9
    assert not {"coefficient", "binscatter"} & {chart["type"] for chart in charts}
    # The summary's bar chart in standard deviations, then each regression step's bars of its family's Ys (here the
    # fixture panel is too small for the course estimates, so each shows the saved Y alone), per 1-pp increase in X.
    summary = markdown.split("## 关键证据摘要", 1)[1].split("## 理解题答题记录", 1)[0]
    assert summary.count('"type":"diverging-bar"') == 5
    # The section opens with the generated-data disclosure in bold, before any number.
    from gvcsim.report_render import GENERATED_Y_DISCLOSURE

    assert summary.lstrip().startswith(f"**{GENERATED_Y_DISCLOSURE}**")
    regression = [chart for chart in charts if chart["type"] == "diverging-bar"]
    assert regression[0]["title"] == "四步保存的结果（都换算成标准差）"
    assert [item["sub"] for item in regression[0]["items"]] == [
        "步骤 11 · 贸易流",
        "步骤 12 · 生产",
        "步骤 13 · 长度",
        "步骤 14 · 网络",
    ]
    for step, chart in zip(range(11, 15), regression[1:]):
        assert chart["title"] == f"步骤 {step} · 你保存的 Y：当期＋滞后合计（X 每高 1 个百分点）"
        (item,) = chart["items"]
        assert item["saved"] is True
        assert item["ci_low"] <= item["value"] <= item["ci_high"]
        assert chart["x_label"].endswith("Y 单位：个百分点）" if step < 13 else "Y 单位：个标准差）")


def test_report_renders_authoritative_result_fixture_without_calling_estimator(tmp_path, monkeypatch):
    # rendering_server_results supplies these numbers as server output; this
    # formatting test does not assert that browser results are trusted.
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    session = _complete()
    session["steps"]["11"]["data"]["run"] = {
        "settings": {"method": "twfe_intensity"},
        "design": {"outcome": "trade", "equation": "y = policy + FE"},
        "result": {
            "status": "ok",
            "n_obs": 42,
            "n_entities": 21,
            "n_times": 2,
            "n_clusters": 20,
            "coefs": [{"name": "policy", "coef": 1.2, "se": 0.3, "p": 0.01, "ci_low": 0.6, "ci_high": 1.8}],
        },
    }
    _sign_run(session["steps"]["11"]["data"]["run"])
    report = build(session, "同学")
    assert report.provenance["years"] == REPORT_YEARS
    assert report.provenance["release_id"] == "2" * 32
    assert report.provenance["quiz_version"] == quizzes.QUIZ_VERSION
    assert report.provenance["quiz_versions"] == {
        str(step): "course-quiz-v11" if 10 <= step <= 14 else "course-quiz-v8" for step in range(1, 15)
    }
    assert report.provenance["course_release"] == config.COURSE_RELEASE
    assert report.provenance["runs"][0]["step"] == 11
    assert report.provenance["runs"][0]["result"]["cumulative"]["coef"] == 1.2
    review = report.provenance["review"]
    assert [item["step"] for item in review["results"]] == [11, 12, 13, 14]
    assert review["results"][0]["value"] == 1.2
    assert review["results"][0]["value_text"] == "+1.20"
    assert review["results"][0]["unit"] == "百分点"
    assert review["research_question"] in report.markdown
    assert all(title in report.markdown for item in review["evidence"] for title in item["chart_titles"])
    assert "1.2" in report.markdown and "未缓存的重新计算，不采用浏览器保存的数字" in report.markdown
    assert "[0.5721, 1.8279]" in report.markdown
    assert "| X 各项合计 | +1.20 个百分点 | 1.2000 | [0.5721, 1.8279] | 0.3000 | 4.00 | 0.0008 |" in report.markdown
    assert "## 关键证据摘要" in report.markdown
    assert X_COLUMN in report.markdown
    assert "+1.20 个百分点" in report.markdown
    assert "## 技术附录：保存的回归结果" in report.markdown
    # The raw coefficient states its scale, next to the per-percentage-point reading used in the body.
    assert (
        "| 变量 | X 每高 1 个百分点的关联（该行项／合计） | 系数（X 按份额计） | 95% 区间（按系数计） | 标准误（按国家聚类） | t 值 | p 值 |"
        in report.markdown
    )
    # Four decimals for every number but p, as the page's 详细数字 table prints them.
    # Each X term is read per point too, as on the page's 详细数字 table (one set of decimals for X, L1.X and the sum).
    assert "| 关税暴露 X | +0.72 个百分点 | 0.7200 |" in report.markdown
    assert "| 关税暴露 L1.X | +0.48 个百分点 | 0.4800 |" in report.markdown
    assert "4 位有效数字" not in report.markdown and "保留 4 位小数" in report.markdown
    # Versions and the session digest are listed only under "报告溯源", at the end; the unused macro controls
    # are not mentioned at all.
    body, provenance = report.markdown.split("## 报告溯源", 1)
    assert "数据来源：OECD ICIO 2023 版" in body
    for detail in (TEACHING_VERSION, X_COLUMN, "会话摘要", "2" * 32):
        assert detail not in body
        assert detail in provenance
    assert "宏观控制变量" not in report.markdown and "控制变量" not in provenance
    assert "## " not in provenance
    assert report.provenance["runs"][0]["model_snapshot"] == model_snapshot("trade")
    assert report.provenance["runs"][0]["variable_catalog"] == variable_catalog("trade")
    assert "关税回归部分（步骤 10–14）" in report.markdown
    assert "模拟" not in report.markdown.split("## 关键证据摘要")[0]
    disclosure = report.provenance["simulation_contract"]["source_filter_disclosure"]
    assert f"首年共有 {disclosure['source_baseline_rows']} 个国家×行业" in report.markdown
    assert f"其中 {disclosure['excluded_source_baseline_rows']} 个没有进入样本：美国是加征关税的一方" in report.markdown
    assert f"剩下 {disclosure['published_entities']} 个用于四项回归" in report.markdown
    assert "预设" not in report.markdown
    assert (
        "扣掉各国家×行业自身的平均水平和每年的共同变化、并控制同期的汇率变动、GDP 对数和贸易开放度后，若关税暴露 X 持续高 1 个百分点，从第二年起，外国增加值项占比平均高 1.20 个百分点（当期＋滞后合计的条件关联）。"
        in report.markdown
    )
    assert (
        "- **可以支持的表述**：扣掉各国家×行业自身的平均水平和每年的共同变化、并控制同期的汇率变动、GDP 对数和贸易开放度后，若关税暴露 X 持续高 1 个百分点，从第二年起"
        in report.markdown
    )
    # The method notes state the tariff's scope, the parallel-trends premise and the SD basis.
    assert (
        "美国分两批对被加税国家的货物行业（ICIO 行业 A–C）加税" in report.markdown
        and "非货物行业 τ = 0" in report.markdown
    )
    assert "前提是没有关税时两组的 Y 会平行变化" in report.markdown
    assert "扣掉各国家×行业平均水平和每年共同变化后 Y 的标准差" in report.markdown
    assert (
        "- **按步骤 10 的例子换算**：CHN 中国 · s1 的 X 为 2.00 个百分点，若 X 持续保持该数值，第二年起与 X 相关的差异约为 +2.40 个百分点（Y 偏高）。"
        in report.markdown
    )
    assert "本实验没有生成冲击后的投入产出表或网络" not in report.markdown
    assert "不能证明真实关税" not in report.markdown
    assert (
        "标准误（估计值的不确定程度）按国家聚类计算（同一国家的记录允许一起波动），95% 区间据此计算，是近似值"
        in report.markdown
    )
    assert "区间可能偏窄" in report.markdown
    # The interval is named for what it is, once, where the results start.
    assert "区间说明：95% 区间是真实系数的合理取值范围，包含 0 时方向不确定。" in report.markdown
    assert "估计值可能落在" not in report.markdown
    # The sample-building exclusion and each run's own check are two different stages.
    assert "与上述剔除互不重复" in report.markdown
    # Step 14's unit is explained next to its number, not only in the appendix.
    body = report.markdown.split("## 关键证据摘要", 1)[1].split("## 技术附录", 1)[0]
    step_14 = body.split("### 步骤 14", 1)[1]
    assert "- **单位**：模拟分数单位。这一步的 Y 是课程生成的分数（高低顺序参照真实网络指标）" in step_14
    assert "不是步骤 5、9 里以百万美元计的加权总度" in step_14
    # The appendix note on coefficient units, in plain steps.
    assert "两次换算抵消" not in report.markdown
    assert "先除以 100 再乘以 100，两栏数值相同" in report.markdown
    assert "一除一乘" not in report.markdown
    assert "标称" not in report.markdown
    assert "Goodman-Bacon" not in report.markdown

    assert "路径指标只看连接、不看金额" in report.markdown
    assert report.provenance["network_algorithm"] == "gephi-compatible-directed-unweighted-positive-v1"
    assert report.provenance["indicator_data_source"]["kind"] == "observed-indicator-input"
    assert report.provenance["simulated_macro_controls"]["kind"] == "deterministic-teaching-mock"
    assert "宏观控制变量" not in report.markdown
    assert "Not WDI data" not in report.markdown


def test_report_preserves_the_full_accepted_research_question(tmp_path, monkeypatch):
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    session = _complete()
    question = "问" * (REFLECTION_TEXT_LIMIT - 1) + "终"
    session["steps"]["15"]["data"]["research_question"] = question

    report = build(session, "同学")

    assert question in report.markdown
    frontend = (config.ROOT / "frontend" / "src" / "labs" / "steps" / "report-lab-logic.ts").read_text()
    assert f"export const REFLECTION_MAX_LENGTH = {REFLECTION_TEXT_LIMIT};" in frontend


def test_report_preserves_reflection_paragraphs_and_markdown_characters(tmp_path, monkeypatch):
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    session = _complete()
    evidence_text = "第一段引用 `treated×post` | 置信区间。\n\n第二段保留学生自己的段落结构与标点。"
    session["steps"]["15"]["data"]["evidence_interpretation"] = evidence_text

    report = build(session, "同学")

    assert evidence_text in report.markdown


def test_reflection_over_the_advertised_limit_blocks_report():
    session = _complete()
    session["steps"]["15"]["data"]["research_question"] = "问" * (REFLECTION_TEXT_LIMIT + 1)

    blocked = check_gate(session)

    assert any(item["step"] == 15 and "不能超过" in "".join(item["missing"]) for item in blocked)


@pytest.mark.parametrize("prose", ["说明\n\n~~~\n未闭合", "说明\n```\n代码", "``````\n\n# 标题\n```\n"])
def test_reflection_preserves_text_inside_an_unbreakable_literal_block(prose):
    block = report_observed._reflection_value(prose)
    opening, body = block.split("\n", 1)
    fence = opening.removesuffix("gvcsim-reflection")
    assert set(fence) == {"`"} and len(fence) >= 3
    assert body == prose + "\n" + fence
    assert fence not in prose


def test_malformed_only_saved_run_blocks_report(tmp_path, monkeypatch):
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    session = _complete()
    session["steps"]["11"]["data"]["run"] = {"design": {"outcome": "trade"}, "result": "forged"}
    blocked = check_gate(session)
    assert any(item["step"] == 11 and "计算贸易流回归" in "".join(item["missing"]) for item in blocked)
    with pytest.raises(ReportGateError):
        build(session, "同学")


@pytest.mark.parametrize(
    "mutation",
    [
        lambda coefficient: coefficient.update(name="wrong_x"),
        lambda coefficient: coefficient.update(coef=float("nan")),
        lambda coefficient: coefficient.pop("p"),
        lambda coefficient: coefficient.update(ci_low=0.3, ci_high=0.2),
        lambda coefficient: coefficient.update(se=0.0),
    ],
    ids=["wrong-x", "nan-coef", "missing-p", "reversed-ci", "zero-se"],
)
def test_saved_run_parser_rejects_malformed_fixed_twfe_inference(mutation):
    run = _ok_run("trade")
    mutation(run["result"]["coefs"][0])

    assert report_saved_run._parse_saved_run(run, "trade") is None


@pytest.mark.parametrize("status", ["insufficient", "invalid_design", []])
def test_non_inferential_saved_run_does_not_satisfy_valid_regression_gate(status):
    session = _complete()
    session["steps"]["11"]["data"]["run"]["result"].update(
        {
            "status": status,
            "support": {"status": status, "suppress_inference": True},
        }
    )

    blocked = check_gate(session)

    assert any(item["step"] == 11 and "计算贸易流回归" in "".join(item["missing"]) for item in blocked)


def test_comparison_table_keeps_fixed_shock_and_estimand_label(tmp_path, monkeypatch):
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    session = _complete()
    session["steps"]["12"]["data"]["run"] = _ok_run("production")

    markdown = build(session, "同学").markdown

    assert X_COLUMN in markdown
    assert "（双向固定效应，TWFE）" in markdown


def test_report_carries_release_qc_disclosures(tmp_path, monkeypatch):
    _artifacts(tmp_path, disclosure=True)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    report = build(_complete(), "同学")
    assert report.provenance["qc"]["years"]["2020"]["requires_disclosure"] is True
    assert "## 数据检查" in report.markdown
    # A lead-in says what the check names are before the names themselves (kept as the QC contract writes them).
    assert "需要留意的项目（检查名保留系统原文）" in report.markdown
    assert (
        "提醒（检查发现个别特殊取值，例如负的增加值；这些取值来自原始数据，已保留）：因子投入与派生指标定义域（VA/TLS）"
        in report.markdown
    )
    assert (
        "通过，附说明（检查通过，只记录了在容差内的微小偏差或特殊取值）：维度一致性与索引对齐（Z/Y/A/L/x/OUT）"
        in report.markdown
    )
    # Chinese and Latin letters are spaced in check names; a name under 提醒 is not repeated under 通过.
    assert "原始 OUT = Z 列和 + VA + TLS" in report.markdown or "原始OUT" not in report.markdown


def test_report_discloses_output_economic_warnings_without_blocking_publication(tmp_path, monkeypatch):
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    metadata = artifacts.dataset_metadata(tmp_path)
    # A valid signed ratio can lie outside [0, 1]. Exercise the real check and
    # summary serializer before persisting the warning into a signed release.
    frame = pd.DataFrame({"FVA_share": [-0.02]})
    warning = output_quality._panel_share_economic_domains(
        {"panel_country_year": frame, "panel_industry_year": frame}, 2020
    )
    path = tmp_path / "qc_outputs_2020.json"
    checks = json.loads(path.read_text())
    checks = [warning if check["name"] == warning["name"] else check for check in checks]
    path.write_text(json.dumps(checks), encoding="utf-8")
    output_summary = output_quality.summarize_output_checks(checks)
    metadata["output_qc"]["years"]["2020"] = output_summary
    metadata["integrity"] = artifacts.release_integrity_metadata(tmp_path, metadata["years"])
    _rewrite_metadata(tmp_path, metadata)

    assert output_summary["publishable"] is True
    summary = _qc_release_summary({"outputs": metadata["output_qc"]})
    assert summary["requires_disclosure"] is True
    assert summary["warning"] == [warning["name"]]
    report = build(_complete(), "同学")
    assert (
        "提醒（检查发现个别特殊取值，例如负的增加值；这些取值来自原始数据，已保留）：panel_share_economic_domains"
        in report.markdown
    )
    assert report.provenance["output_qc"]["years"]["2020"]["warnings"] == [warning["name"]]


def test_report_merges_singular_and_plural_warnings_once():
    summary = _qc_release_summary(
        {
            "inputs": {"warning": ["shared", "input"]},
            "outputs": {"years": {"2020": {"warnings": ["shared", "output"]}}},
        }
    )
    assert summary["warning"] == ["shared", "input", "output"]
    assert summary["requires_disclosure"] is True
    assert _qc_release_summary({"warnings": []})["requires_disclosure"] is False


def test_report_rejects_missing_or_unsupported_qc_contract(tmp_path, monkeypatch):
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    metadata = artifacts.dataset_metadata(tmp_path)
    metadata.pop("qc_contract")
    _rewrite_metadata(tmp_path, metadata)
    with pytest.raises(ReportGateError) as missing:
        build(_complete(), "同学")
    assert "课程数据暂时不可用" in "".join(missing.value.missing[0]["missing"])

    _artifacts(tmp_path)
    metadata = artifacts.dataset_metadata(tmp_path)
    metadata["qc_contract"]["version"] = 99
    _rewrite_metadata(tmp_path, metadata)
    with pytest.raises(ReportGateError) as unsupported:
        build(_complete(), "同学")
    assert "课程数据暂时不可用" in "".join(unsupported.value.missing[0]["missing"])


def test_report_includes_saved_experiment_snapshots_and_event_scope(tmp_path, monkeypatch):
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    session = _complete()
    session["steps"]["1"]["data"].update(
        {
            "slice": {"year": 2020, "table": "z", "row_country": "CHN", "col_country": "USA"},
            "observation": {
                "row": "CHN_D01T02",
                "column": "USA_D01T02",
                "value": 228.0672,
                "year": 2020,
                "table": "z",
            },
        }
    )
    session["steps"]["7"]["data"].update(
        {
            "year": 2020,
            "chart": "quadrant",
            "compared": ["CHN", "USA"],
            "metric": "3b_VA_GVC_C_share",
            "observations": [
                {
                    "entity": country,
                    "country": country,
                    "year": 2020,
                    "value": value,
                    "metric": "3b_VA_GVC_C_share",
                    "unit": "比例",
                    "release": "ICIO-2023",
                    "scope": "country",
                    "source": "explicit-indicator-comparison",
                }
                for country, value in (("CHN", 0.12), ("USA", 0.08))
            ],
        }
    )
    session["steps"]["10"]["data"].update(
        {
            "viewed_shock_types": ["tariff", "sanctions", "export_control"],
            "viewed_events": ["示例事件"],
            "selected_event_key": "示例事件::2018-07-06",
        }
    )

    report = build(session, "同学")

    assert "CHN 中国·D01T02（行·供给方） → USA 美国·D01T02（列·使用方） = 228.07 百万美元" in report.markdown
    assert "×" not in report.markdown.split("记录的单元格")[1].split("\n")[0]
    assert "年份：2020" in report.markdown
    assert "表：中间投入 Z" in report.markdown
    assert "学生选定的比较：CHN 中国、USA 美国" in report.markdown
    assert "| CHN 中国 | 2020 | 复杂 GVC 生产份额 | 比例 | 0.120 |" in report.markdown
    assert "仅用于探索定位，不限定下游回归样本" in report.markdown
    assert "按所选冲击类型汇总该类型全部已编码事件" in report.markdown
    assert "当前目录无法确认来源状态" in report.markdown
    assert "不是政策机关发布的名单" in report.markdown
    assert "## 结论" in report.markdown
    assert "关税冲击是否改变出口中的外国增加值份额" in report.markdown


def test_report_carries_catalogue_event_source_status_and_urls(tmp_path, monkeypatch):
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    disclosure = "事件事实与课程数值映射必须分开。"
    monkeypatch.setattr(
        report_observed,
        "events_metadata",
        lambda: [
            {
                "name": "美国232钢铝关税",
                "source_status": "official_event_source_complete",
                "source_disclosure": disclosure,
                "source_urls": ["https://www.federalregister.gov/api/v1/documents/2018-05477.json"],
            },
            {
                "name": "中方对美反制关税",
                "source_status": "teaching_encoding_no_event_source",
                "source_disclosure": disclosure,
                "source_urls": [],
            },
        ],
    )
    session = _complete()
    session["steps"]["10"]["data"].update(
        {
            "viewed_events": ["美国232钢铝关税", "中方对美反制关税"],
            "selected_event_key": "美国232钢铝关税::2018-03-23",
        }
    )

    report = build(session, "同学")

    assert "美国232钢铝关税：官方事件/日期来源完整" in report.markdown
    assert "https://www.federalregister.gov/api/v1/documents/2018-05477.json" in report.markdown
    assert "中方对美反制关税：没有逐项事件 URL 的教学编码" in report.markdown
    sources = report.provenance["viewed_shock_event_sources"]
    assert [item["name"] for item in sources] == ["美国232钢铝关税", "中方对美反制关税"]


def test_report_binds_step1_cell_to_the_slice_it_was_captured_from(tmp_path, monkeypatch):
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    session = _complete()
    session["steps"]["1"]["data"].update(
        {
            "slice": {"year": 2019, "table": "y", "row_country": "USA", "col_country": "CHN"},
            "observation": {
                "row": "CHN_D01T02",
                "column": "USA_D01T02",
                "value": 228.0672,
                "year": 2020,
                "table": "z",
                "row_country": "CHN",
                "col_country": "USA",
            },
        }
    )

    markdown = build(session, "同学").markdown

    assert "年份：2020" in markdown
    assert "表：中间投入 Z" in markdown
    assert "表=y" not in markdown.split("### 步骤 1")[1].split("###")[0]
    assert "年份=2019" not in markdown.split("### 步骤 1")[1].split("###")[0]


def test_report_says_when_the_step1_cell_was_recorded_by_default(tmp_path, monkeypatch):
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    session = _complete()
    observation = {
        "row": "CHN_D01T02",
        "column": "USA_D01T02",
        "value": 228.0672,
        "year": 2020,
        "table": "z",
        "row_country": "CHN",
        "col_country": "USA",
    }
    session["steps"]["1"]["data"]["observation"] = {**observation, "auto": True}
    step1 = build(session, "同学").markdown
    assert "- 记录的单元格（系统默认记录，学生未另选）：CHN 中国·D01T02（行·供给方）" in step1
    assert all(item["step"] != 1 for item in check_material_gate(session))

    session["steps"]["1"]["data"]["observation"] = observation
    step1 = build(session, "同学").markdown
    assert "- 记录的单元格：CHN 中国·D01T02（行·供给方）" in step1
    assert "系统默认记录" not in step1


def test_report_observation_reading_states_supply_direction_per_table():
    z_obs = {"row": "CHN_D01T02", "column": "USA_C10T12", "value": 1.5, "table": "z"}
    y_obs = {"row": "CHN_D01T02", "column": "USA_HFCE", "value": 1.5, "table": "y"}
    accounts_obs = {"row": "CHN_D01T02", "column": "VA", "value": 1.5, "table": "accounts"}
    assert (
        teaching_report._observation_reading(z_obs)
        == "CHN 中国·D01T02（行·供给方） → USA 美国·C10T12 食品饮料烟草（列·使用方） = 1.5 百万美元"
    )
    assert (
        teaching_report._observation_reading(y_obs)
        == "CHN 中国·D01T02（行·供给方） → USA 美国·居民最终消费支出（列·最终需求） = 1.5 百万美元"
    )
    assert teaching_report._observation_reading(accounts_obs) == "CHN 中国·D01T02 的 VA（增加值） = 1.5 百万美元"


def test_report_marks_suppressed_inference_and_reasons(tmp_path, monkeypatch):
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    session = _complete()
    session["steps"]["11"]["data"]["run"] = {
        "design": {"outcome": "trade", "depvar_label": "FVA 份额", "equation": "y = policy + FE"},
        "result": {
            "status": "insufficient",
            "status_reasons": ["处理聚类不足"],
            "support": {"status": "insufficient", "suppress_inference": True, "treated_clusters": 1},
            "n_obs": 20,
            "coefs": [{"name": "policy", "coef": -0.2, "se": 0.1, "p": None, "ci_low": None, "ci_high": None}],
        },
    }
    _sign_run(session["steps"]["11"]["data"]["run"])

    report = build(session, "同学")

    assert "这一项不显示 95% 区间" in report.markdown
    assert "处理聚类不足" in report.markdown
    assert "| 关税暴露 X | -0.120 个百分点 | -0.1200 | 不显示 | — | — | 不显示 |" in report.markdown
    # The sum at the decimals its terms need (-0.120 beside -0.200, not -0.20), as the page's 详细数字 column.
    assert "| X 各项合计 | -0.200 个百分点 | -0.2000 | 不显示 | — | — | 不显示 |" in report.markdown


def test_report_translates_settings_controls_and_rounds_display_values(tmp_path, monkeypatch):
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    session = _complete()
    session["steps"]["11"]["data"]["run"] = {
        "design": {
            "outcome": "trade",
            "depvar_label": "FVA 份额",
            "equation": "FVA_share_ijt = treated×post + controls",
            "granularity": "country_industry",
            "shock_type": "tariff",
            "method": "did",
            "control_mode": "icio_derived",
            "price_mode": "nominal",
            "scenario": "clean",
            "controls": ["log_gdp_proxy"],
        },
        "result": {
            "status": "warning",
            "n_obs": 16348,
            "n_entities": 4000,
            "n_times": 5,
            "n_clusters": 76,
            "coefs": [
                {
                    "name": "treated×post",
                    "coef": 0.0013729825631389496,
                    "se": 0.001556326861714243,
                    "p": 0.38049053387270826,
                    "ci_low": -0.0017273795304135428,
                    "ci_high": 0.0044733446566914414,
                },
                {"name": "log_gdp_proxy", "coef": -0.028947058783405005, "se": 0.014101910976155195},
            ],
        },
    }
    _sign_run(session["steps"]["11"]["data"]["run"])

    markdown = build(session, "同学").markdown

    assert "双向固定效应（TWFE） · 国家×行业 · 控制：汇率变动" in markdown
    assert "+0.0014 个百分点" in markdown
    assert "[-0.0017, +0.0045] 个百分点" in markdown
    assert "方向不确定" in markdown
    assert "关税暴露 X" in markdown
    assert "总增加值规模(log, ICIO GVA proxy)" not in markdown
    assert "0.0013729825631389496" not in markdown
    assert "并控制同期的汇率变动、GDP 对数和贸易开放度（双向固定效应，TWFE）" in markdown
    assert "若 X 持续高 1 个百分点，第一年只计当期项，第二年起计当期＋滞后合计" in markdown
    assert "twfe_intensity ×" not in markdown
    assert "icio_derived" not in markdown


@pytest.mark.parametrize("status", ["insufficient", "invalid_design"])
def test_complete_stopped_diagnosis_satisfies_report_gate_without_hiding_it(tmp_path, monkeypatch, status):
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    session = _complete()
    data = session["steps"]["11"]["data"]
    assert "qualified_run" not in data
    result = data["run"]["result"]
    result["status"] = status
    result["status_reasons"] = ["实际配对支持不足或处理路径不相容"]
    result["support"] = {"status": status, "suppress_inference": True, "reasons": result["status_reasons"]}
    result["diagnostics"] = {"study_contract": "economics-v2"}
    for coefficient in [*result["coefs"], result["cumulative"]]:
        coefficient.update(p=None, ci_low=None, ci_high=None, stars="")
    assert check_gate(session) == []
    report = build(session, "诊断学习者")
    assert "这一项不显示 95% 区间" in report.markdown
    assert "实际配对支持不足或处理路径不相容" in report.markdown
    # A forged inferential field cannot turn a stopped result into acceptable evidence.
    result["coefs"][0]["p"] = 0.001
    assert any(item["step"] == 11 for item in check_gate(session))


def _country_reference_csvs(path: Path, values: dict[str, float]) -> None:
    """Country CSVs where PLv_GVC rises by 0.1 a year from the given 2016 values."""
    for year in range(2016, 2021):
        pd.DataFrame(
            {"country": list(values), "PLv_GVC": [value + (year - 2016) / 10 for value in values.values()]}
        ).to_csv(path / f"indicators_country_{year}.csv", index=False)


def test_country_reference_matches_the_page_rule(tmp_path, monkeypatch):
    from gvcsim.report_reference import country_reference

    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    _country_reference_csvs(tmp_path, {"CHN": 1.0, "USA": 2.0, "DEU": 2.0, "JPN": 4.0, "KOR": 5.0, "ROW": 9.0})
    reference = country_reference("PLv_GVC", 2016)
    assert reference is not None
    # ROW excluded; linear quartiles as pandas/numpy; ties share the better rank.
    assert reference["n"] == 5
    assert reference["median"] == pytest.approx(2.0)
    assert reference["p25"] == pytest.approx(2.0)
    assert reference["p75"] == pytest.approx(4.0)
    assert reference["ranks"] == {"KOR": 1, "JPN": 2, "USA": 3, "DEU": 3, "CHN": 5}
    assert country_reference("PLv_GVC", 2030) is None
    assert country_reference("no_such_metric", 2016) is None
    # Integer-typed columns (numpy ints) are read like floats rather than silently dropped.
    pd.DataFrame({"country": ["CHN", "USA", "DEU"], "degree": [3, 1, 2]}).to_csv(
        tmp_path / "indicators_country_2016.csv", index=False
    )
    counts = country_reference("degree", 2016)
    assert counts is not None and counts["median"] == 2 and counts["ranks"] == {"CHN": 1, "DEU": 2, "USA": 3}


def test_country_level_trend_and_same_year_charts_show_the_global_median(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    _country_reference_csvs(tmp_path, {"CHN": 4.0, "USA": 5.0, "DEU": 3.0, "JPN": 3.5, "KOR": 6.0})
    session = _complete()
    data = session["steps"]["8"]["data"]
    data["compared"] = ["CHN", "USA"]
    data["indicator_selection"] = {"view": "trend", "metric": "PLv_GVC"}
    data["observations"] = [
        dict(
            item,
            metric="PLv_GVC",
            value=value + (year - 2016) / 10,
            year=year,
            unit="长度单位",
            source="explicit-indicator-trend",
        )
        for item, value in zip(data["observations"], (4.0, 5.0))
        for year in range(2016, 2021)
    ]
    (chart,) = teaching_report._observed_charts(data, 8, data["observations"])
    median = next(series for series in chart["series"] if series.get("reference"))
    assert median["label"] == "全球中位数（5 个经济体）"
    assert [point["value"] for point in median["points"]] == pytest.approx([4.0, 4.1, 4.2, 4.3, 4.4])
    assert "两国" not in chart["title"] and "全球中位数" in chart["title"]
    section = "\n".join(report_observed._observed_evidence_section(session)).split("### 步骤 8", 1)[1]
    section = section.split("### 步骤 9", 1)[0]
    assert (
        "在 5 个经济体中（从高到低），CHN 中国 2016 年与 2020 年均为第 3 位；USA 美国 2016 年与 2020 年均为第 2 位"
        in section
    )
    assert '"_context"' not in section and '"reference":true' in section

    # Same-year comparison: the two countries plus a median bar, read with their ranks.
    data["indicator_selection"] = {"view": "comparison", "metric": "PLv_GVC"}
    data["observations"] = [
        dict(item, year=2020, source="explicit-indicator-comparison")
        for item in data["observations"]
        if item["year"] == 2016
    ]
    (bar,) = teaching_report._observed_charts(data, 8, data["observations"])
    assert [item["label"] for item in bar["items"]][-1] == "全球中位数（5 个经济体）"
    assert bar["items"][-1]["value"] == pytest.approx(4.4)
    assert bar["items"][-1]["reference"] is True and not any(item.get("reference") for item in bar["items"][:-1])
    section = "\n".join(report_observed._observed_evidence_section(session)).split("### 步骤 8", 1)[1]
    assert "全球中位数 4.400" in section and "CHN 中国第 3 位" in section


def test_step9_report_reads_the_industry_against_the_same_industry_worldwide(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    for year in (2016, 2020):
        pd.DataFrame(
            [
                (country, industry, value + (year - 2016) + (0 if industry == "C26" else 100))
                for country, value in (("CHN", 50.0), ("USA", 40.0), ("DEU", 30.0), ("JPN", 10.0), ("ROW", 999.0))
                for industry in ("C26", "C27")
            ],
            columns=["country", "industry", "betweenesscentrality"],
        ).to_csv(tmp_path / f"indicators_industry_{year}.csv", index=False)
    session = _complete()
    data = session["steps"]["9"]["data"]
    data["compared"] = ["CHN", "USA"]
    base = {
        "metric": "betweenesscentrality",
        "unit": "未归一化介数",
        "release": "ICIO-2023",
        "scope": "country-industry",
    }
    data["observations"] = [
        {
            **base,
            "entity": f"{country}·C26",
            "country": country,
            "industry": "C26",
            "year": year,
            "value": value + (year - 2016),
            "source": "explicit-network-trend",
        }
        for country, value in (("CHN", 50.0), ("USA", 40.0))
        for year in (2016, 2020)
    ]
    (trend,) = teaching_report._observed_charts(data, 9, data["observations"])
    median = next(series for series in trend["series"] if series.get("reference"))
    assert median["label"] == "全球中位数（同行业，4 个经济体）"
    assert [point["value"] for point in median["points"]] == pytest.approx([35.0, 39.0])
    assert "全球中位数" in trend["title"]
    section = "\n".join(report_observed._observed_evidence_section(session)).split("### 步骤 9", 1)[1]
    assert (
        "在 4 个经济体的同一行业中（从高到低），CHN 中国 2016 年与 2020 年均为第 1 位；USA 美国 2016 年与 2020 年均为第 2 位"
        in section
    )

    # Ranking: each industry's pair of bars is followed by that industry's global median.
    data["observations"] = [
        {
            **base,
            "entity": f"{country}·{industry}",
            "country": country,
            "industry": industry,
            "year": 2020,
            "value": value,
            "source": "explicit-network-ranking",
        }
        for industry, values in (("C27", (154.0, 144.0)), ("C26", (54.0, 44.0)))
        for country, value in zip(("CHN", "USA"), values)
    ]
    (ranking,) = teaching_report._observed_charts(data, 9, data["observations"])
    assert [(item["label"], item.get("group")) for item in ranking["items"]] == [
        ("C27 电气设备", "CHN 中国"),
        ("C27 电气设备", "USA 美国"),
        ("C27 电气设备", "全球中位数（同行业，4 个经济体）"),
        ("C26 计算机电子光学", "CHN 中国"),
        ("C26 计算机电子光学", "USA 美国"),
        ("C26 计算机电子光学", "全球中位数（同行业，4 个经济体）"),
    ]
    assert ranking["items"][2]["value"] == pytest.approx(139.0)
    assert [bool(item.get("reference")) for item in ranking["items"]] == [False, False, True] * 2
    section = "\n".join(report_observed._observed_evidence_section(session)).split("### 步骤 9", 1)[1]
    # Extremes are read among the saved countries only, never the median bars.
    assert (
        "最高为 CHN 中国 · C27 电气设备（154）" in section and "最低为 USA 美国 · C26 计算机电子光学（44）" in section
    )

    # A ranking saved for one industry also gets that industry's global median, as the section intro says.
    data["observations"] = [item for item in data["observations"] if item["industry"] == "C26"]
    (single,) = teaching_report._observed_charts(data, 9, data["observations"])
    assert [(item["label"], item.get("group")) for item in single["items"]] == [
        ("C26 计算机电子光学", "CHN 中国"),
        ("C26 计算机电子光学", "USA 美国"),
        ("C26 计算机电子光学", "全球中位数（同行业，4 个经济体）"),
    ]
    assert single["items"][2]["value"] == pytest.approx(39.0)
    assert single["title"] == "步骤 9 · 网络指标可视化：2020 年 · C26 计算机电子光学 · 介数：所选国家与同行业全球中位数"
    section = "\n".join(report_observed._observed_evidence_section(session)).split("### 步骤 9", 1)[1]
    assert "全球中位数（同行业，4 个经济体）为 39" in section


def test_step9_long_ranking_is_cut_at_an_industry_and_counts_only_saved_readings(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    industries = [f"S{index:02d}" for index in range(15)]
    pd.DataFrame(
        [
            (country, industry, value)
            for country, value in (("CHN", 9.0), ("USA", 5.0), ("DEU", 3.0))
            for industry in industries
        ],
        columns=["country", "industry", "betweenesscentrality"],
    ).to_csv(tmp_path / "indicators_industry_2020.csv", index=False)
    session = _complete()
    data = session["steps"]["9"]["data"]
    data["compared"] = ["CHN", "USA"]
    data["observations"] = [
        {
            "entity": f"{country}·{industry}",
            "country": country,
            "industry": industry,
            "year": 2020,
            "value": value - index / 100,
            "metric": "betweenesscentrality",
            "unit": "未归一化介数",
            "release": "ICIO-2023",
            "scope": "country-industry",
            "source": "explicit-network-ranking",
        }
        for index, industry in enumerate(industries)
        for country, value in (("CHN", 9.0), ("USA", 5.0))
    ]
    section = "\n".join(report_observed._observed_evidence_section(session)).split("### 步骤 9", 1)[1]
    chart = json.loads(section.split("```gvcsim-chart\n", 1)[1].split("\n```", 1)[0])
    # 15 industries x (2 countries + median) = 45 bars; cut after 13 whole industries.
    assert len(chart["items"]) == 39
    assert chart["items"][-1]["group"].startswith("全球中位数")
    assert "前 26 / 30 条读数" in section


def test_rank_reading_marks_ties_and_skips_a_ranking_everyone_shares():
    def ref(ranks, ties, n=76):
        return {"n": n, "ranks": ranks, "ties": ties}

    tied = {"references": {"2016": ref({"CHN": 21}, {"CHN": 56}), "2020": ref({"CHN": 11}, {"CHN": 66})}}
    assert (
        report_observed._rank_reading(tied, ["CHN"])
        == "在 76 个经济体中（从高到低），CHN 中国从并列第 21 位变为并列第 11 位"
    )
    plain = {"references": {"2020": ref({"CHN": 54}, {"CHN": 1})}}
    assert report_observed._rank_reading(plain, ["CHN"]) == "在 76 个经济体中（从高到低），CHN 中国第 54 位"
    everyone = {
        "references": {"2016": ref({"CHN": 1}, {"CHN": 76}), "2020": ref({"CHN": 1}, {"CHN": 76})},
        "scope": "的同一行业",
    }
    assert report_observed._rank_reading(everyone, ["CHN"]) == "全部 76 个经济体的同一行业数值相同，排名不作比较"
    one_end = {"references": {"2016": ref({"CHN": 1}, {"CHN": 76}), "2020": ref({"CHN": 3}, {"CHN": 1})}}
    assert report_observed._rank_reading(one_end, ["CHN"]) == (
        "在 76 个经济体中（从高到低），CHN 中国从不分名次变为第 3 位（不分名次：该年全部经济体数值相同）"
    )
    # An industry with no output in that country (LUX·A03) is flagged, not ranked last.
    idle = {
        "references": {
            "2016": {**ref({"USA": 16}, {"USA": 1}), "no_output": ["LUX"]},
            "2020": {**ref({"USA": 16}, {"USA": 1}), "no_output": ["LUX"]},
        },
        "scope": "的同一行业",
    }
    assert report_observed._rank_reading(idle, ["LUX", "USA"]) == (
        "在 76 个经济体的同一行业中（从高到低），LUX 卢森堡该行业无产出，不排名；USA 美国 2016 年与 2020 年均为第 16 位"
    )


def test_view_only_keys_never_change_the_experiment_sections():
    """Keys excluded from the report fingerprint must not reach the printed report either.

    Otherwise browsing could change the report text while step 15 still shows it as current.
    """
    from gvcsim.classroom import records

    session = _complete()
    before = _experiment_sections(session)
    browsed = copy.deepcopy(session)
    browsed["steps"]["1"]["data"]["slice"] = {"year": 2016, "table": "y", "row_country": "DEU", "col_country": "FRA"}
    browsed["steps"]["2"]["data"].update(year=2017, country="KOR")
    browsed["steps"]["6"]["data"].update(year=1999, chart="unrelated-browse")
    browsed["steps"]["9"]["data"].update(chart="network", drill="DEU", heat_sort="betweenness", heat_coverage="all")
    assert records.report_fingerprint(browsed) == records.report_fingerprint(session)
    assert _experiment_sections(browsed) == before
    # A step 1 record without its capture context prints the cell but never the browsed slice.
    partial = copy.deepcopy(session)
    partial["steps"]["1"]["data"]["observation"] = {"row": "CHN_D01T02", "column": "USA_D01T02", "value": 228.0672}
    partial["steps"]["1"]["data"]["slice"] = {"year": 2016, "table": "y"}
    text = "\n".join(_experiment_sections(partial))
    assert "保存的切片" not in text
    assert "记录的单元格" in text


def _course_overview(*_args, **coefs: float) -> dict:
    """A stand-in for the course estimate of every Y (``estimate_overview``): the fixture panel is too small to fit."""
    defaults = {"share": -0.3, "length": -1.5, "position": -0.08, "network": -2000.0}
    stds = {"share": 0.05, "length": 0.58, "position": 0.17, "network": 500.0}
    return {
        "outcomes": {
            outcome: [
                {
                    "key": item.key,
                    "label": item.label,
                    "kind": item.kind,
                    "default": index == 0,
                    "coef": coefs.get(item.key, defaults[item.kind]),
                    "ci_low": coefs.get(item.key, defaults[item.kind])
                    - abs(coefs.get(item.key, defaults[item.kind])) / 10,
                    "ci_high": coefs.get(item.key, defaults[item.kind])
                    + abs(coefs.get(item.key, defaults[item.kind])) / 10,
                    "status": "ok",
                    "suppress_inference": False,
                    "depvar_within_std": stds[item.kind],
                }
                for index, item in enumerate(items)
            ]
            for outcome, items in ((key, teaching.selectable_baselines(key)) for key in teaching.BASELINES)
        }
    }


def test_report_draws_every_y_of_each_family_with_the_saved_one_marked(tmp_path, monkeypatch):
    """Steps 11–14 carry one bar per Y of the family (the course estimates), the saved Y's bar from the saved run;
    a saved run's binned scatter is no longer drawn."""
    from gvcsim import report_build

    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    monkeypatch.setattr(report_build, "_regression_overview", lambda *_args: _course_overview(DVAex_share=0.55))
    session = _complete()
    run = session["steps"]["11"]["data"]["run"]
    run["result"]["coefs"][0]["coef"] = -0.55
    run["result"]["coefs"][0]["se"] = 0.001
    run["result"]["binscatter"] = {
        "bins": [{"x": -0.02, "y": 0.011, "n": 10}, {"x": 0.02, "y": -0.011, "n": 10}],
        "slope": -0.55,
    }
    _sign_run(run)

    markdown = build(session, "同学").markdown
    charts = [
        json.loads(block)
        for block in re.findall("```gvcsim-chart" + chr(10) + "(.*?)" + chr(10) + "```", markdown, re.S)
    ]
    assert not {"binscatter", "coefficient"} & {chart["type"] for chart in charts}
    trade = next(chart for chart in charts if chart["title"].startswith("步骤 11"))
    assert trade["title"] == "步骤 11 · 贸易流的 2 个 Y：当期＋滞后合计（X 每高 1 个百分点）"
    assert trade["items"] == [
        {
            "label": "外国增加值项占比",
            "value": -0.55,
            "text": "-0.55",
            "ci_low": pytest.approx(-0.5627, abs=1e-4),
            "ci_high": pytest.approx(-0.5373, abs=1e-4),
            "saved": True,
        },
        {"label": "国内增加值出口占比", "value": 0.55, "text": "+0.55", "ci_low": 0.495, "ci_high": 0.605},
    ]
    step_11 = markdown.split("### 步骤 11 · 贸易流回归", 1)[1].split("### ", 1)[0]
    assert "| 关税暴露 当期＋滞后合计（X 每高 1 个百分点） | **-0.55 个百分点** |" in step_11
    assert "- 图中标“已保存”的是你保存的 Y，下表是它的详细数字" in step_11
    # Steps 13 and 14 mix units, so their bars are in standard deviations with the native value first.
    network = next(chart for chart in charts if chart["title"].startswith("步骤 14"))
    assert len(network["items"]) == len(teaching.BASELINES["network"])
    assert network["x_label"] == "当期＋滞后合计（X 每高 1 个百分点；Y 单位：个标准差）"
    assert network["items"][1]["text"] == "-20.00（-0.040 个标准差）"
    assert "介数" in [item["label"] for item in network["items"]]
    assert "未缓存的重新计算，不采用浏览器保存的数字" in markdown
    assert "其余 Y 的条形是课程用同一份数据、同一个模型算出的结果" in markdown


def test_a_saved_step_run_counts_only_on_the_step_default_y():
    """A step's saved result is the default model on the step's default Y; another Y is not reportable."""
    from gvcsim.report_saved_run import _parse_saved_run, _saved_runs

    session = _complete()
    run = session["steps"]["13"]["data"]["run"]
    assert _parse_saved_run(run, "length") is not None
    stale = copy.deepcopy(run)
    stale["model_snapshot"]["baseline"] = "GVCPs"
    assert _parse_saved_run(stale, "length") is None
    forged = copy.deepcopy(run)
    forged["design"]["baseline"] = "FVA_share"
    assert _parse_saved_run(forged, "length") is None
    # A same-family Y, consistently signed, is still not the step's result.
    run["design"]["baseline"] = "GVCPs"
    _sign_run(run)
    assert run["model_snapshot"]["baseline"] == "GVCPs"
    assert _parse_saved_run(run, "length") is None
    assert 13 not in {item["step"] for item in _saved_runs(session)}


def test_technical_appendix_states_the_chosen_y_unit_not_the_family_unit():
    from gvcsim.report_render import _run_sections

    run = {
        "step": 13,
        "outcome": "length",
        "design": {"depvar_label": "GVC 位置指数", "depvar_kind": "position", "equation": "Y = βX + FE"},
        "result": {"status": "ok", "coefs": []},
    }
    lines = _run_sections([run])
    assert (
        "- 单位：比值，无单位（前向 GVC 段长度 ÷ 后向 GVC 段长度，以 1 为分界）；另附标准差换算（1 个标准差约等于这个 Y 平常上下波动的典型幅度，已扣除各国家×行业自身水平和各年共同变化）"
        in lines
    )
    assert "- 结果指标 Y：GVC 位置指数" in lines
    default = {**run, "design": {"depvar_label": "前向生产长度", "equation": "Y = βX + FE"}}
    assert (
        "- 单位：长度单位（1 个长度单位约等于平均多经过 1 个生产环节）；另附标准差换算（1 个标准差约等于这个 Y 平常上下波动的典型幅度，已扣除各国家×行业自身水平和各年共同变化）"
        in _run_sections([default])
    )


def test_tiny_signed_values_keep_two_significant_figures_like_the_result_card():
    # The page shows toPrecision(2): "-0.0050"; Python's "g" format dropped the trailing zero.
    assert teaching_report._signed(-0.00498, 2) == "-0.0050"
    assert teaching_report._signed(0.000305694, 3) == "+0.00031"


def test_report_metric_labels_match_the_page_labels():
    from gvcsim.report_common import _STUDENT_METRIC_LABELS
    from gvcsim.report_reference import _SHARES

    # The labels steps 6–8 show (frontend topics trade/production/length); the report must print the same names.
    page_labels = {
        "FVA_share": "外国增加值项占比",
        "DVAex_share": "国内增加值出口占比",
        "gross_exports": "总出口（含产品税减补贴）",
        "DVAex": "国内增加值出口",
        "DVArt": "返回国内的增加值",
        "FVA": "外国增加值",
        "taxsub": "产品税减补贴",
        "3b_VA_GVC_C_share": "复杂 GVC 生产份额",
        "3_VA_GVC_share": "前向 GVC 生产总份额",
        "3_FGY_GVC_share": "后向 GVC 生产总份额",
        "1_VA_D_share": "纯国内生产份额",
        "2_VA_RT_share": "传统贸易生产份额",
        "3a_VA_GVC_S_share": "简单 GVC 生产份额",
        "1_VA_D": "纯国内增加值",
        "3_VA_GVC": "GVC 增加值",
        "FGY": "最终品内含全球增加值（后向总量）",
        "1_FGY_D": "纯国内（后向）",
        "3_FGY_GVC": "全部 GVC（后向）",
        "3b_FGY_GVC_C": "复杂 GVC（后向）",
        "GVCPs": "GVC 位置指数（前向 GVC 段／后向 GVC 段）",
        "Pos_TPL": "总长度位置指数（前向总长／后向总长）",
    }
    assert {key: _STUDENT_METRIC_LABELS.get(key) for key in page_labels} == page_labels
    # Every share metric the pages derive has a global reference (median and rank) in the report.
    assert {key for key in page_labels if key.endswith("_share")} <= set(_SHARES)


def test_bold_markup_closes_before_chinese_punctuation():
    """CommonMark cannot close ** after "。" when a Chinese character follows; the report keeps punctuation outside."""
    import re as _re

    session = _complete()
    text = "\n".join(_experiment_sections(session))
    assert not _re.search(r"[。：；，]\*\*[^\s*|]", text)


def test_report_regression_headings_name_the_step_not_its_default_y(tmp_path, monkeypatch):
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    markdown = build(_complete(), "同学").markdown
    summary = markdown.split("## 关键证据摘要", 1)[1].split("## 理解题答题记录", 1)[0]
    appendix = markdown.split("## 技术附录", 1)[1].split("## 数据检查", 1)[0]
    # A saved run may use another Y than the step title's default, so the headings name the regression only;
    # the saved Y follows below them ("结果指标 Y").
    for step, name in ((11, "贸易流回归"), (12, "生产回归"), (13, "长度回归"), (14, "网络回归")):
        # One saved run per step: no "（用于汇总表）" marker is needed.
        assert f"### 步骤 {step} · {name}\n" in summary
        assert f"### 步骤 {step} · {name}\n" in appendix
    headings = [line for line in (summary + appendix).splitlines() if line.startswith("### 步骤 1")]
    assert len(headings) == 8 and not any("关税与" in line for line in headings)
    # An open direction gets a caution, not "可以支持的表述".
    assert summary.count("- **表述提醒**：95% 区间包含 0") == 4
    assert "可以支持的表述" not in summary
    # The step 10 example is converted in each step, as on the page.
    assert summary.count("- **按步骤 10 的例子换算**：CHN 中国 · s1 的 X 为 2.00 个百分点") == 4
    assert "但区间包含 0，差异的高低方向并不确定。" in summary


def test_report_example_conversion_reads_like_the_page():
    from gvcsim.report_render import _example_conversion

    example = {
        "country": "CAN",
        "industry": "C29",
        "teaching_tariff_exposure": 0.2325,
        "teaching_tariff_rate_tau": 0.25,
    }
    coefficient = {"coef": -0.55}
    line = _example_conversion("trade", {}, coefficient, True, example)
    assert line is not None and line.endswith(
        "的 X 为 23.25 个百分点，若 X 持续保持该数值，第二年起与 X 相关的差异约为 -12.79 个百分点（Y 偏低）。"
    )
    length = _example_conversion("length", {"depvar_kind": "length"}, {"coef": -1.8}, True, example)
    assert length is not None and length.endswith("约为 -0.419 个长度单位（Y 偏短）。")
    imposer = _example_conversion("trade", {}, coefficient, True, {**example, "country": "USA"})
    assert imposer is not None and "属于加征关税的一方，按设计不在回归样本中" in imposer
    untaxed = _example_conversion(
        "trade", {}, coefficient, True, {**example, "teaching_tariff_exposure": 0, "teaching_tariff_rate_tau": 0}
    )
    assert untaxed is not None and untaxed.endswith("未被加税，X = 0，按估计没有与 X 相关的差异。")
    assert _example_conversion("trade", {}, coefficient, True, None) is None


def test_report_example_conversion_multiplies_the_printed_numbers():
    """The printed -0.55 × the printed 20.44 = -11.24, not the unrounded -0.5517 × 20.44 = -11.28 (as on the page)."""
    from gvcsim.report_render import _example_conversion

    example = {
        "country": "CAN",
        "industry": "C29",
        "teaching_tariff_exposure": 0.2044,
        "teaching_tariff_rate_tau": 0.25,
    }
    coefficient = {"coef": -0.5517, "ci_low": -0.61, "ci_high": -0.49}
    line = _example_conversion("trade", {}, coefficient, True, example)
    assert line is not None and line.endswith(
        "的 X 为 20.44 个百分点，若 X 持续保持该数值，第二年起与 X 相关的差异约为 -11.24 个百分点（Y 偏低）。"
    )


def test_report_example_x_uses_step_ten_digits():
    """X reads as on step 10 (frontend ``workedNumbers``), so the conversion checks by hand: 0.22 × 40.80 ≈ 8.98."""
    from gvcsim.report_render import _example_conversion, worked_numbers

    assert worked_numbers(0.0089776, 0.25, 0.0089776 * 0.25) == ("0.898", "0.22")
    # w just above two decimals' reach (IDN B07_08): one more for w, not eight.
    assert worked_numbers(0.0000616123, 0.25, 0.0000616123 * 0.25) == ("0.006", "0.0015")
    assert worked_numbers(0.000985, 0.25, 0.000985 * 0.25) == ("0.10", "0.025")
    assert worked_numbers(0.93, 0.25, 0.93 * 0.25) == ("93.00", "23.25")
    assert worked_numbers(0.000033, 0.25, 0.000033 * 0.25) == ("0.0033", "0.00083")
    assert worked_numbers(0, 0.25, 0) == ("0", "0")
    example = {
        "country": "SVK",
        "industry": "C26",
        "teaching_tariff_exposure": 0.0089776 * 0.25,
        "teaching_tariff_rate_tau": 0.25,
        "teaching_export_share_w": 0.0089776,
    }
    line = _example_conversion("network", {"depvar_kind": "network"}, {"coef": 4080}, True, example)
    assert (
        line is not None
        and "的 X 为 0.22 个百分点，若 X 持续保持该数值，第二年起与 X 相关的差异约为 +8.98 个模拟分数单位" in line
    )
    # Without w (an older record), two decimals as before.
    del example["teaching_export_share_w"]
    line = _example_conversion("network", {"depvar_kind": "network"}, {"coef": 4080}, True, example)
    assert line is not None and "的 X 为 0.22 个百分点" in line


def test_report_network_standardized_size_uses_three_decimals_below_point_one():
    _, effect, interval = teaching_report._natural_effect(
        "network",
        {"method": "twfe_intensity"},
        {"status": "ok", "depvar_within_std": 1000},
        {"name": "teaching_tariff_exposure", "coef": -4590, "ci_low": -4800, "ci_high": -4300},
    )
    # Two decimals would read "幅度约 0.05" next to "约 [-0.05, -0.04]": the point on its interval's edge.
    assert effect.endswith("（幅度约 0.046 个标准差）")
    assert interval.endswith("（约 [-0.048, -0.043] 个标准差）")
    _, large, large_interval = teaching_report._natural_effect(
        "network",
        {"method": "twfe_intensity"},
        {"status": "ok", "depvar_within_std": 100},
        {"name": "teaching_tariff_exposure", "coef": -4590, "ci_low": -6000, "ci_high": -3000},
    )
    assert large.endswith("（幅度约 0.46 个标准差）") and large_interval.endswith("（约 [-0.60, -0.30] 个标准差）")


def test_report_example_conversion_below_network_precision_says_so():
    from gvcsim.report_render import _example_size

    assert _example_size("network", -0.49 * 0.0000039) == "不到 0.00001 个模拟分数单位"
    assert _example_size("network", -4000 * 0.0932) == "373 个模拟分数单位"


def _network_reading(coef: float, low: float, high: float, std: float) -> tuple[str, str]:
    _, effect, interval = teaching_report._natural_effect(
        "network",
        {"method": "twfe_intensity"},
        {"status": "ok", "depvar_within_std": std},
        {"name": X_COLUMN, "coef": coef, "ci_low": low, "ci_high": high},
    )
    return effect, interval


def test_report_network_interval_ends_share_the_estimate_digits():
    """Closeness read "[-0.01, -0.0047]": one end at 2 decimals, the other at two significant digits (page too)."""
    from gvcsim.report_common import network_interval_digits

    effect, interval = _network_reading(-0.4884, -0.5045, -0.4722, 0.11)
    assert effect.startswith("-0.0049 个模拟分数单位（幅度约 ")
    assert interval.startswith("[-0.0050, -0.0047] 个模拟分数单位（约 [")
    # The other network Ys keep their two decimals.
    effect, interval = _network_reading(-4080, -4180, -3980, 850)
    assert effect.startswith("-40.80 个模拟分数单位") and interval.startswith("[-41.80, -39.80] 个模拟分数单位")
    effect, interval = _network_reading(-5933, -6400, -5466, 1300)
    assert effect.startswith("-59.33 个模拟分数单位") and interval.startswith("[-64.00, -54.66] 个模拟分数单位")
    # Same rule as the page's networkIntervalDigits.
    assert network_interval_digits(-0.004884, (-0.005045, -0.004722)) == 4
    assert network_interval_digits(-0.004884, (-0.004891, -0.004877)) == 5
    assert network_interval_digits(-40.8, (-41.8, -39.8)) == 2
    # The association sentence states the same unsigned size.
    from gvcsim.report_common import _effect_size

    reading = _effect_size(
        "network", {"depvar_kind": "network"}, {"coef": -0.4884, "ci_low": -0.5045, "ci_high": -0.4722}
    )
    assert reading == "0.0049 个模拟分数单位"


def test_report_generation_time_is_written_like_the_page(tmp_path, monkeypatch):
    """The page shows "2026-10-09 09:31"; the report used to add an ISO offset ("09:33+09:00")."""
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    markdown = build(_complete(), "同学").markdown
    line = next(line for line in markdown.splitlines() if line.startswith("- 生成时间："))
    assert re.fullmatch(r"- 生成时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}。", line)


def test_report_step_ten_states_the_scenario_and_who_is_taxed(tmp_path, monkeypatch):
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    panel = pd.read_csv(tmp_path / "panel_teaching.csv")
    overview = teaching.country_exposure_overview(panel)
    taxed = {str(item["country"]): bool(item["taxed"]) for item in overview["countries"]}
    # The example followed: the most exposed record of the last year, and a comparison country in the same industry
    # (untaxed when the fixture has one, as CRI is next to CAN on the page).
    year = int(panel.year.max())
    first_row = panel.loc[panel.year.eq(year)].sort_values(X_COLUMN, ascending=False).iloc[0]
    first, industry = str(first_row.country), str(first_row.industry)
    candidates = [
        str(code)
        for code in panel.loc[panel.year.eq(year) & panel.industry.eq(industry), "country"]
        if str(code) != first
    ]
    other = next((code for code in candidates if not taxed[code]), candidates[0])
    session = _complete()
    observation = {
        "country": first,
        "industry": industry,
        "year": year,
        "teaching_export_share_w": float(first_row.teaching_export_share_w),
        "teaching_tariff_rate_tau": float(first_row.teaching_tariff_rate_tau),
        "teaching_tariff_exposure": float(first_row.teaching_export_share_w)
        * float(first_row.teaching_tariff_rate_tau),
        "version": TEACHING_VERSION,
    }
    session["steps"]["10"]["data"].update(
        {
            "teaching_country": first,
            "teaching_year": year,
            "teaching_industry": industry,
            "teaching_observation": observation,
            "compared": [first, other],
        }
    )
    markdown = build(session, "同学").markdown

    # The saved-snapshot section's step 10 (the quiz record has a heading of the same name).
    snapshots = markdown.split("## 保存的实验快照", 1)[1]
    step_ten = snapshots.split("### 步骤 10 · 认识关税暴露 X", 1)[1].split("###", 1)[0]
    status = {code: "被加税" if flag else "未被加税" for code, flag in taxed.items()}
    assert (
        f"- 两国趋势示例：{country_label(first)}（{status[first]}）、{country_label(other)}（{status[other]}） · "
        f"{_sector(industry)} · 全部可用年份"
    ) in step_ten
    rule_year = overview["taxed_rule"]["year"]
    (scenario_line,) = [line for line in step_ten.splitlines() if line.startswith("- 情景：")]
    assert scenario_line.startswith(
        f"- 情景：美国分两批对 {rule_year} 年对美货物贸易顺差达到或超过 10 亿美元的 "
        f"{overview['taxed_countries']} 国的货物（农业、采矿业和制造业，ICIO 行业 A–C）加征 25% 关税："
    )
    assert scenario_line.endswith(f"非货物行业不加税；其余 {overview['untaxed_countries']} 国未被加税。")
    # The scenario comes before the example, as at the top of step 10.
    assert step_ten.index("- 情景：") < step_ten.index("- 两国趋势示例：")

    # Each step's conversion follows both examples, as the page does: the comparison country's clause from the panel.
    row = panel.loc[panel.country.eq(other) & panel.industry.eq(industry) & panel.year.eq(year)].iloc[0]
    summary = markdown.split("## 关键证据摘要", 1)[1].split("## 理解题答题记录", 1)[0]
    conversions = [line for line in summary.splitlines() if line.startswith("- **按步骤 10 的例子换算**：")]
    assert len(conversions) == 4
    label = f"{country_label(other)} · {_sector(industry)}"
    for line in conversions:
        assert line.startswith(f"- **按步骤 10 的例子换算**：{country_label(first)} · {_sector(industry)} ")
        if row[X_COLUMN] > 0:
            assert f"；{label} 的 X 为 " in line
        elif row["teaching_tariff_rate_tau"] > 0:
            assert line.endswith(f"；{label} 被加税但首年不向美国出口（w = 0），X = 0，按估计没有与 X 相关的差异。")
        elif industry[:1] not in ("A", "B", "C"):
            # The fixture's industry "s1" is not an ICIO goods code: a service under v8, never taxed.
            assert line.endswith(f"；{label} 不是货物行业，不在加税范围内（τ = 0），X = 0，按估计没有与 X 相关的差异。")
        else:
            assert line.endswith(f"；{label} 未被加税，X = 0，按估计没有与 X 相关的差异。")


def test_report_step_ten_without_the_panel_keeps_the_recorded_example():
    session = _complete()
    session["steps"]["10"]["data"].update({"compared": ["CHN", "USA"], "teaching_industry": "s1"})
    step_ten = "\n".join(_experiment_sections(session)).split("### 步骤 10 · 认识关税暴露 X", 1)[1].split("###", 1)[0]
    # No scenario without the release; the market is named for what it is either way.
    assert "- 情景：" not in step_ten
    assert "- 两国趋势示例：CHN 中国、USA 美国（加征关税的一方） · s1" in step_ten


def test_report_scenario_line_and_two_example_conversion_read_like_step_ten():
    from gvcsim.report_render import _example_conversion, _scenario_line, _with_tax_status

    flags = {"taxed": {"CAN": True, "CRI": False}}
    assert _with_tax_status("CAN", flags) == f"{country_label('CAN')}（被加税）"
    assert _with_tax_status("CRI", flags) == f"{country_label('CRI')}（未被加税）"
    assert _with_tax_status("USA", flags) == f"{country_label('USA')}（加征关税的一方）"
    assert _with_tax_status("PER", flags) == country_label("PER")

    assert _scenario_line(None) is None
    # Two waves: the line names both, largest surpluses first, as step 10 does; each taxed country's start year.
    waves = {
        "taxed_countries": 37,
        "untaxed_countries": 38,
        "tariff_rate": 0.25,
        "policy_year": 2018,
        "taxed_rule": {"min_million_usd": 1000.0, "year": 2016, "scope": "goods industries (ICIO sectors A-C)"},
        "waves": [
            {"wave": 1, "start_year": 2018, "min_million_usd": 10000.0, "countries": 14},
            {"wave": 2, "start_year": 2019, "min_million_usd": 1000.0, "countries": 23},
        ],
        "taxed": {"CAN": True, "MEX": True, "CRI": False},
        "start_year": {"CAN": 2018, "MEX": 2019},
    }
    assert _scenario_line(waves) == (
        "- 情景：美国分两批对 2016 年对美货物贸易顺差达到或超过 10 亿美元的 37 国的货物（农业、采矿业和制造业，"
        "ICIO 行业 A–C）加征 25% 关税：对美货物顺差 ≥ 100 亿美元的 14 国 2018 年起，其余 23 国 2019 年起；"
        "非货物行业不加税；其余 38 国未被加税。"
    )
    assert _with_tax_status("MEX", waves) == f"{country_label('MEX')}（被加税，2019 年起）"
    assert _with_tax_status("CRI", waves) == f"{country_label('CRI')}（未被加税）"
    service = {"country": "CAN", "industry": "O", X_COLUMN: 0.0, "teaching_tariff_rate_tau": 0.0}
    service_line = _example_conversion("trade", {}, {"coef": -0.55}, True, [service])
    assert service_line == (
        f"- **按步骤 10 的例子换算**：{country_label('CAN')} · {_sector('O')} 不是货物行业，不在加税范围内（τ = 0），X = 0，"
        "按估计没有与 X 相关的差异。"
    )
    taxed = {"country": "CAN", "industry": "C29", X_COLUMN: 0.2325, "teaching_tariff_rate_tau": 0.25}
    untaxed = {"country": "CRI", "industry": "C29", X_COLUMN: 0.0, "teaching_tariff_rate_tau": 0.0}
    line = _example_conversion("trade", {}, {"coef": -0.55}, True, [taxed, untaxed])
    assert line == (
        f"- **按步骤 10 的例子换算**：{country_label('CAN')} · {_sector('C29')} 的 X 为 23.25 个百分点，若 X 持续保持该数值，第二年起与 X 相关的"
        f"差异约为 -12.79 个百分点（Y 偏低）；{country_label('CRI')} · {_sector('C29')} 未被加税，X = 0，按估计没有与 X 相关的差异。"
    )
    # An open direction is said once, after the converted example, not after the untaxed one.
    open_line = _example_conversion("trade", {}, {"coef": -0.55}, False, [untaxed, taxed])
    assert open_line is not None and open_line.endswith("；但区间包含 0，差异的高低方向并不确定。")
    assert open_line.count("区间包含 0") == 1


def _sector(code: str) -> str:
    from gvcsim.report_labels import sector_label

    return sector_label(code)


def test_report_appendix_numbers_match_the_page_detail_table():
    """The appendix prints the coefficient, SE and both interval ends with four decimals, as the page's 详细数字
    table does (``toFixed(4)``): "[-0.4109, -0.3790]", never "[-0.4109, -0.379]" or "-1.841" next to "-1.8414"."""
    from gvcsim.report_render import _technical_estimate_tables

    result = {
        "status": "ok",
        "coefs": [
            {
                "name": X_COLUMN,
                "coef": -1.84138,
                "se": 0.0398641,
                "t": -46.19,
                "p": 0.00002,
                "ci_low": -0.41094,
                "ci_high": -0.37902,
            }
        ],
    }
    lines = _technical_estimate_tables({"depvar_kind": "length"}, result, suppressed=False, outcome="length")
    row = next(line for line in lines if line.startswith("| 关税暴露 X |"))
    assert row == "| 关税暴露 X | -0.0184 个长度单位 | -1.8414 | [-0.4109, -0.3790] | 0.0399 | -46.19 | <0.0001 |"


def test_report_appendix_groups_thousands_like_the_page_detail_table():
    """Step 14's raw coefficients are in the thousands: "-4,080.3723 [-4,158.5420, -4,002.2026]", as the page prints
    them (``fixed4``), with the per-point reading in the headline's digits."""
    from gvcsim.report_render import _technical_estimate_tables

    result = {
        "status": "ok",
        "depvar_within_std": 850,
        "coefs": [
            {
                "name": X_COLUMN,
                "coef": -4080.37226,
                "se": 39.88,
                "t": -102.3163,
                "p": 0.00001,
                "ci_low": -4158.542,
                "ci_high": -4002.2026,
            }
        ],
    }
    lines = _technical_estimate_tables({"depvar_kind": "network"}, result, suppressed=False, outcome="network")
    row = next(line for line in lines if line.startswith("| 关税暴露 X |"))
    assert row == (
        "| 关税暴露 X | -40.80 个模拟分数单位 | -4,080.3723 | [-4,158.5420, -4,002.2026] | 39.8800 | -102.32 | <0.0001 |"
    )


def test_report_appendix_reads_every_x_term_per_point_like_the_page_detail_table():
    """The page's 详细数字 table reads X, L1.X and their sum per point of X, at one set of decimals (the most any of
    them needs); a control row has none."""
    from gvcsim.regression.spec import EXCHANGE_RATE_COLUMN, X_LAG_COLUMNS
    from gvcsim.report_render import _technical_estimate_tables

    def term(name, coef, low, high):
        return {"name": name, "coef": coef, "se": 0.1, "t": 1.0, "p": 0.5, "ci_low": low, "ci_high": high}

    result = {
        "status": "ok",
        "coefs": [
            term(X_LAG_COLUMNS[0], -1.2, -1.5, -0.9),
            term(X_LAG_COLUMNS[1], -0.62, -0.9, -0.34),
            term(EXCHANGE_RATE_COLUMN, 0.3, 0.1, 0.5),
        ],
        "cumulative": term("cumulative", -1.82, -2.2, -1.44),
    }
    lines = _technical_estimate_tables({"depvar_kind": "length"}, result, suppressed=False, outcome="length")
    cells = {line.split(" | ")[0].removeprefix("| "): line.split(" | ")[1] for line in lines if line.startswith("| ")}
    assert cells["关税暴露 X"] == "-0.0120 个长度单位"
    assert cells["关税暴露 L1.X"] == "-0.0062 个长度单位"
    assert cells["X 各项合计"] == "-0.0182 个长度单位"
    assert cells["汇率变动"] == "—"


def test_summary_table_gives_a_share_its_size_in_standard_deviations(monkeypatch):
    """As the page's 四项回归结果汇总 (``shareSize``): a share's reading is followed by "（幅度约 x 个标准差）", which the
    other Ys carry in their reading already; none without inference."""
    from gvcsim import report_render
    from gvcsim.report_common import share_size

    monkeypatch.setattr(report_render, "_result_is_reportable", lambda result, design: True)
    coefficient = {"name": X_COLUMN, "coef": -0.55, "ci_low": -0.7, "ci_high": -0.4}
    result = {"status": "ok", "depvar_within_std": 0.09, "coefs": [coefficient]}
    run = {"step": 11, "outcome": "trade", "design": {"outcome": "trade", "depvar_label": "外国增加值项占比"}}
    lines = report_render._comparison_table([{**run, "result": result}])
    row = next(line for line in lines if line.startswith("| 11 |"))
    assert "| -0.55 个百分点（幅度约 0.061 个标准差） | [-0.70, -0.40] 个百分点 |" in row
    assert share_size("trade", run["design"], {**result, "depvar_within_std": 1000}, coefficient) == (
        "（幅度约 不到 0.001 个标准差）"
    )
    suppressed = {**result, "support": {"suppress_inference": True}}
    assert share_size("trade", run["design"], suppressed, coefficient) == ""
    assert share_size("length", {}, result, coefficient) == ""


def test_report_example_conversion_groups_thousands_like_the_page():
    from gvcsim.report_render import _example_size

    assert _example_size("network", -1382.4) == "1,382 个模拟分数单位"
    assert _example_size("network", 12.345) == "12.3 个模拟分数单位"


def _experiment(spec, snapshot=None) -> dict:
    return {
        "spec": spec.canonical().to_dict(),
        "saved_at": "2026-10-11T09:00:00Z",
        "snapshot": snapshot or {"result": {"coefs": [{"name": "teaching_tariff_exposure", "coef": 99.0}]}},
    }


def test_report_appendix_recomputes_the_experiment_each_step_put_into_the_report(tmp_path, monkeypatch):
    """模型实验: each step with an experiment gets a table with the default model first; the numbers come from the
    saved model, so a tampered snapshot changes nothing, and a step without one (or with it removed) is left out."""
    from gvcsim.regression.design import RegressionDesign
    from gvcsim.regression.spec import DEFAULT_SPEC, EXCHANGE_RATE_COLUMN, GDP_COLUMN, OPENNESS_COLUMN, ModelSpec

    from test_model_spec import _panel

    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    regression_service.clear_result_cache()
    plain = build(_complete(), "同学")
    assert "附录：模型实验" not in plain.markdown and "按你保存的设定" not in plain.markdown
    assert plain.provenance["custom_results"] == []
    # The small release fixture has no tariff (X = 0 everywhere): the model says it could not be recomputed.
    failing = _complete()
    failing["steps"]["11"]["data"]["experiment"] = _experiment(ModelSpec((0,), (), ("year",)))
    lines = build(failing, "同学").markdown.split("## 附录：模型实验", 1)[1]
    assert (
        "- 自定义（去掉 L1\\.X；去掉汇率变动；去掉 GDP 对数；去掉贸易开放度；固定效应：年份 FE）：X；无控制变量；年份 FE；未加入同期汇率控制项。"
        "这次没能重算：关税暴露 X 在这个设定下无法估计" in lines
    )
    # The rest of this test reads a teaching-shaped panel with two tariff waves.
    panel = _panel()
    monkeypatch.setattr(
        regression_service, "read_teaching_panel", lambda: (artifacts.release_identity(tmp_path), panel)
    )
    regression_service.clear_result_cache()

    no_rate = ModelSpec((0, 1), ((GDP_COLUMN, 0), (OPENNESS_COLUMN, 0)), ("country_industry", "year"))
    country_year = ModelSpec((0, 1), ((EXCHANGE_RATE_COLUMN, 0),), ("country_industry", "country_year"))
    custom_name = "自定义（去掉 GDP 对数；去掉贸易开放度；固定效应：国家×行业 + 国家×年份 FE）"
    # Markdown-escaped in the report, as every model name ("+" is written "\+").
    escaped_name = "自定义（去掉 GDP 对数；去掉贸易开放度；固定效应：国家×行业 \\+ 国家×年份 FE）"
    session = _complete()
    # The fixture panel carries step 11's Y only: step 11 recomputes, step 13 says it could not, step 12 has none.
    session["steps"]["11"]["data"]["experiment"] = _experiment(country_year)
    session["steps"]["12"]["data"]["experiment"] = None
    session["steps"]["13"]["data"]["experiment"] = _experiment(no_rate)
    report = build(session, "同学")
    markdown = report.markdown
    appendix = markdown.split("## 附录：模型实验", 1)[1].split("\n## ", 1)[0]
    assert "每步最多一个" in appendix
    # One table a step; a preset's model is named after the preset, any other as a custom setting (escaped).
    assert "### 步骤 11 · 贸易流回归（Y：外国增加值项占比）" in appendix
    # The course's design value sits under the per-point row with each column's deviation from it.
    assert re.search(
        r"\| 课程设定值（X 每高 1 个百分点） \| -0\.550? 个百分点；(幅度比设定值[大小] \d+%|与设定值几乎相同|方向与设定值相反)",
        appendix,
    )
    assert f"| 变量 | 默认模型 | {escaped_name} |" in appendix
    assert "### 步骤 13 · 长度回归（Y：" in appendix
    assert "| 变量 | 默认模型 | 去掉汇率变动 |" in appendix
    assert "### 步骤 12" not in appendix and "### 步骤 14" not in appendix
    assert "控制变量都是国家层面的逐年数值：汇率变动 = 本币兑美元的年变动率（%，负为贬值）（课程生成）" in appendix
    assert "GDP 对数 = ln（模拟 GDP，美元）；首年以 ICIO 国家增加值规模校准（课程生成）" in appendix
    step11 = appendix.split("### 步骤 13", 1)[0]
    # The recomputed numbers, not the snapshot's 99.
    for spec in (DEFAULT_SPEC, country_year):
        run = regression_service.cached_run(panel, RegressionDesign("trade", teaching=True, spec=spec))
        x = next(item for item in run["result"]["coefs"] if item["name"] == X_COLUMN)
        assert _fixed4(x["coef"]) in step11
    assert "99.0000" not in appendix
    # Coefficient and SE belong to the same printable row/cell, never separate pagination units.
    x_row = next(line for line in step11.splitlines() if line.startswith("| X |"))
    assert x_row.count(" `(") == 2
    assert not any(line.startswith("|  |") for line in appendix.splitlines())
    # The exchange rate is absorbed by country × year effects and said so; the default column's model is summarised.
    assert (
        f"- {escaped_name}：X + L1.X；汇率变动；国家×行业 + 国家×年份 FE；同期汇率由国家×年份 FE 吸收（不论是否勾选）；已省略（被国家×年份 FE 吸收：汇率变动）"
        in step11
    )
    assert "- 默认模型：X + L1.X；汇率变动、GDP 对数、贸易开放度；国家×行业 + 年份 FE" in step11
    assert "| 国家×年份 FE | 否 | 是 |" in step11
    assert "| 国家 FE | 是 | 是 |" in step11
    assert "| 观测值 |" in step11 and "| 组内 R² |" in step11 and "| F（自由度） |" in step11
    # Under the cumulative relation, each column's sum per 1 percentage point of X, as the page's table reads it.
    per_point = next(line for line in step11.splitlines() if line.startswith("| 合计：X 每高 1 个百分点 |"))
    assert step11.index("| X 各项合计 |") < step11.index(per_point)
    cells = per_point.strip(" |").split(" | ")[1:]
    assert len(cells) == 2 and all(cell.endswith(" 个百分点（当期＋滞后合计）") for cell in cells)
    default_run = regression_service.cached_run(panel, RegressionDesign("trade", teaching=True, spec=DEFAULT_SPEC))
    # The first column's decimals, one more when the two sums would read alike (the page's sharedPerPointDigits).
    total = default_run["result"]["cumulative"]["coef"]
    assert cells[0] in {f"{total:+.2f} 个百分点（当期＋滞后合计）", f"{total:+.3f} 个百分点（当期＋滞后合计）"}
    assert cells[0] != cells[1]
    (chart,) = [json.loads(block) for block in re.findall(r"```gvcsim-chart\n(.*?)\n```", step11, re.S)]
    assert [item["label"] for item in chart["items"]] == ["默认模型", "自定义（3 处改动）"]
    for bar, spec in zip(chart["items"], (DEFAULT_SPEC, country_year), strict=True):
        recomputed = regression_service.cached_run(panel, RegressionDesign("trade", teaching=True, spec=spec))
        for key, source in (("value", "coef"), ("ci_low", "ci_low"), ("ci_high", "ci_high")):
            assert bar[key] == recomputed["result"]["cumulative"][source]
    # Step 13 could not be recomputed on this fixture: said per column, no chart.
    step13 = appendix.split("### 步骤 13", 1)[1]
    assert step13.count("这次没能重算") == 2 and "```gvcsim-chart" not in step13
    assert "注：括号内为按国家聚类的标准误。\\*\\*\\* p\\<0.01" in appendix
    assert report.provenance["custom_results"] == [
        {"step": 11, "name": custom_name, "outcome": "trade", "baseline": "FVA_share", "spec": country_year.to_dict()},
        {"step": 13, "name": "去掉汇率变动", "outcome": "length", "baseline": "PLv_GVC", "spec": no_rate.to_dict()},
    ]
    # Each step's evidence names its experiment.
    summary = markdown.split("## 关键证据摘要", 1)[1].split("## 理解题答题记录", 1)[0]
    # A custom model is named by what it changes (as on the page), escaped as a typed name would be.
    assert f"- 你在本步做了一个模型实验：{escaped_name}，见附录“模型实验”。" in summary
    assert "- 你在本步做了一个模型实验：去掉汇率变动，见附录“模型实验”。" in summary
    assert summary.count("你在本步做了一个模型实验") == 2
    # The methods note says the appendix is the one part recomputed.
    assert "“模型实验”附录中的模型则按你保存的设定在生成报告时重新计算。" in markdown

    tampered = copy.deepcopy(session)
    tampered["steps"]["11"]["data"]["experiment"]["snapshot"] = {"result": {"coefs": [{"coef": -1e9}]}}
    tampered_appendix = build(tampered, "同学").markdown.split("## 附录：模型实验", 1)[1].split("\n## ", 1)[0]
    assert tampered_appendix == appendix
    regression_service.clear_result_cache()


def test_report_appendix_reads_each_x_sum_per_percentage_point():
    """The appendix's "合计：X 每高 1 个百分点" row (the page's ``perPointRow``): the first column's decimals for every
    column, the years each sum covers, and an empty cell where a model could not be recomputed."""
    from gvcsim.regression.spec import DEFAULT_SPEC, X_LAG_COLUMNS, ModelSpec
    from gvcsim.report_workbench import _per_point_rows

    design = {"outcome": "length", "depvar_kind": "length"}
    x = {"name": X_COLUMN, "coef": -1.1, "ci_low": -1.2, "ci_high": -1.0}
    lag = {"name": X_LAG_COLUMNS[1], "coef": -0.7234, "ci_low": -0.8, "ci_high": -0.65}
    cumulative = {"coef": -1.8234, "ci_low": -1.8952, "ci_high": -1.7516}
    columns = [
        {
            "name": "默认模型",
            "spec": DEFAULT_SPEC,
            "run": {"design": design, "result": {"coefs": [x, lag], "cumulative": cumulative}},
        },
        {
            "name": "只看当年",
            "spec": ModelSpec((0,), (), ("country_industry", "year")),
            "run": {"design": design, "result": {"coefs": [{"name": X_COLUMN, "coef": -1.2}]}},
        },
        {"name": "算不出", "spec": ModelSpec((0, 1), (), ()), "run": "关税暴露 X 在这个设定下无法估计"},
    ]
    assert _per_point_rows(columns) == [
        "| 合计：X 每高 1 个百分点 | -0.0182 个长度单位（当期＋滞后合计） | -0.0120 个长度单位（仅当期 X） |  |"
    ]
    assert _per_point_rows([columns[2]]) == []
    # The X-terms sum row: the one-term model shows its term, as the page does, not an empty cell.
    from gvcsim.report_workbench import _coefficient_rows

    (total,) = [row for row in _coefficient_rows(columns) if row.startswith("| X 各项合计 |")]
    assert total.split(" | ")[2].startswith("-1.2000")
    # A term the model leaves out reads "—", as on the page, not an empty cell.
    (lag_row,) = [row for row in _coefficient_rows(columns) if row.startswith("| L1.X |")]
    assert lag_row.split(" | ")[2] == "—"


def test_report_appendix_never_calls_one_coefficient_a_sum():
    """L1.X dropped from a two-term model: the estimate has no sum, so the cell stays empty rather than printing the
    remaining X term as 当期＋滞后合计."""
    from gvcsim.regression.spec import DEFAULT_SPEC, X_LAG_COLUMNS
    from gvcsim.report_workbench import _per_point_rows

    design = {"outcome": "length", "depvar_kind": "length"}
    x = {"name": X_COLUMN, "coef": -1.1, "ci_low": -1.2, "ci_high": -1.0}
    lag = {"name": X_LAG_COLUMNS[1], "coef": -0.7234, "ci_low": -0.8, "ci_high": -0.65}
    cumulative = {"coef": -1.8234, "ci_low": -1.8952, "ci_high": -1.7516}
    columns = [
        {
            "name": "默认模型",
            "spec": DEFAULT_SPEC,
            "run": {"design": design, "result": {"coefs": [x, lag], "cumulative": cumulative}},
        },
        {
            "name": "L1.X 被剔除",
            "spec": DEFAULT_SPEC,
            "run": {"design": design, "result": {"coefs": [x], "cumulative": None}},
        },
    ]
    assert _per_point_rows(columns) == ["| 合计：X 每高 1 个百分点 | -0.0182 个长度单位（当期＋滞后合计） |  |"]


def test_gate_marks_the_steps_where_only_the_quiz_is_missing(monkeypatch):
    """The page's gate link goes to the quiz when nothing else of the step is missing, whichever quiz message it is."""
    from gvcsim import report_gate

    monkeypatch.setattr(
        report_gate, "check_material_gate", lambda session: [{"step": 2, "title": "指标", "missing": ["记录两个国家"]}]
    )
    # Step 1's quiz was saved for an older version; step 3's was never answered; step 2 also lacks its material.
    session = {"steps": {"1": {"data": {"quiz": {"version": "old", "answers": {}}}}}}
    gate = {item["step"]: item for item in report_gate.check_gate(session)}
    assert gate[1]["quiz_only"] is True and gate[3]["quiz_only"] is True
    assert gate[2]["quiz_only"] is False


def test_report_technical_appendix_writes_the_v11_formula():
    from gvcsim.regression.spec import DEFAULT_SPEC
    from gvcsim.report_render import _formula_line

    assert _formula_line({"spec": DEFAULT_SPEC.to_dict()}) == (
        "- 公式：Y = β₁·X + β₂·L1.X + γ₁·汇率变动 + γ₂·GDP 对数 + γ₃·贸易开放度 + α（每个国家×行业的平均水平）+ λ（每年的共同变化）+ ε（随机波动）"
    )


def test_report_prints_typed_model_names_literally():
    """A typed name cannot turn into Markdown: strikethrough, an autolink or an e-mail link stay plain text."""
    from gvcsim.report_workbench import _name

    joiner = "\u2060"
    # The joiner goes only where GFM would start a link: "www.", "://" and "@".
    assert _name("~~删~~www.ab.cn") == f"\\~\\~删\\~\\~www{joiner}\\.ab\\.cn"
    assert _name("WWW.A.CN") == f"WWW{joiner}\\.A\\.CN"
    assert _name("a@b.cn") == f"a{joiner}\\@b\\.cn"
    assert _name("http://x.y") == f"http{joiner}\\:\\/\\/x\\.y"
    # Elsewhere a name copies as typed: no invisible characters in "模型1.5" or "x.cn".
    assert _name("模型1.5") == "模型1\\.5"
    assert _name("x.cn") == "x\\.cn"
    assert _name("国家×年份") == "国家×年份"
    assert _name("C+I+Y") == "C\\+I\\+Y"


def test_x_sum_labels_name_their_terms_when_not_a_run_of_years():
    from gvcsim.regression.spec import ModelSpec
    from gvcsim.report_workbench import _x_span

    effects = ("country_industry", "year")
    assert [
        _x_span(ModelSpec(lags, (), effects)) for lags in ((0,), (0, 1), (0, 1, 2), (1,), (2,), (0, 2), (1, 2))
    ] == [
        "仅当期 X",
        "当期＋滞后合计",
        "当期至滞后二期合计",
        "仅 L1.X",
        "仅 L2.X",
        "X + L2.X 之和",
        "L1.X + L2.X 之和",
    ]


def test_technical_appendix_names_the_default_models_control():
    from gvcsim.report_render import _run_sections

    run = {
        "step": 11,
        "outcome": "trade",
        "design": {
            "depvar_label": "外国增加值项占比",
            "equation": "Y = βX + FE",
            "method": "twfe_intensity",
            "control_mode": "spec",
            "control_labels": {"teaching_exchange_rate_change": "汇率变动"},
        },
        "result": {"status": "ok", "coefs": []},
    }
    [setting] = [line for line in _run_sections([run]) if line.startswith("- 保存的设定：")]
    assert "控制变量：汇率变动" in setting and "自选" not in setting
    none = {**run, "design": {**run["design"], "control_mode": "none", "control_labels": {}}}
    [setting] = [line for line in _run_sections([none]) if line.startswith("- 保存的设定：")]
    assert "控制变量：不加控制变量" in setting


def test_a_tiny_estimate_and_its_interval_share_decimals():
    """Below the rounding step the value keeps 2 significant digits and its interval ends the same decimals."""
    from gvcsim.report_common import _signed, estimate_digits

    digits = estimate_digits("share", 0.0048, (-0.0072, 0.0168))
    assert [_signed(value, digits) for value in (0.0048, -0.0072, 0.0168)] == ["+0.0048", "-0.0072", "+0.0168"]
    assert estimate_digits("share", 0.00752, (-0.0112, 0.0262)) == 3


def test_step_15_answers_count_visible_characters_as_the_page_does():
    """report_gate.reflection_length and the page's reflectionLength give the same counts (report-lab.test.tsx)."""
    from gvcsim.report_gate import reflection_length

    assert reflection_length("  贸易 😀\n\n分析  ") == 7
    assert reflection_length("😀😀") == 2
    assert reflection_length("👨‍👩‍👧") == 3
    assert reflection_length("🇨🇳") == 2
    assert reflection_length("é") == 1
    assert reflection_length("​" * 40) == 0
    assert reflection_length("‮结果‬") == 2
    assert reflection_length("甲\x1f乙") == 3


def test_invisible_answers_do_not_pass_the_gate(tmp_path, monkeypatch):
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    session = _complete()
    session["steps"]["15"]["data"].update(
        {"research_question": "​" * 12, "evidence_interpretation": "​" * 40, "limitations": "​" * 30}
    )
    blocked = [item for item in check_gate(session) if item["step"] == 15]
    assert blocked and len(blocked[0]["missing"]) == 3


def test_report_prints_the_analysis_without_bidi_overrides_or_runs_of_blank_lines():
    from gvcsim.report_observed import _reflection_value

    block = _reflection_value("第一段\n\n\n\n   \n" + "\n" * 2000 + "第二段‮反过来‬")
    assert block.splitlines()[1:-1] == ["第一段", "", "第二段反过来"]


def test_report_marks_a_default_step_10_example_and_names_accounts_rows(tmp_path, monkeypatch):
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    session = _complete()
    session["steps"]["10"]["data"]["teaching_example_chosen"] = False
    markdown = build(session, "同学").markdown
    assert "换算用的例子（系统默认例子，学生未另选）" in markdown
    session["steps"]["10"]["data"]["teaching_example_chosen"] = True
    assert "系统默认例子" not in build(session, "同学").markdown
    # An accounts-table cell: its row is a country × industry with its own accounts, not a supplier.
    session["steps"]["1"]["data"]["observation"].update(
        {"table": "accounts", "row_country": "BRN", "row_sector": "C29"}
    )
    markdown = build(session, "同学").markdown
    assert (
        "国家（行）：BRN" in markdown and "供给国" not in markdown.split("### 步骤 1", 1)[1].split("### 步骤 2", 1)[0]
    )


def test_custom_report_chart_shortens_long_settings_without_losing_the_full_model_name():
    from gvcsim.regression import workbench
    from gvcsim.regression.spec import CONTROLS, DEFAULT_SPEC, ModelSpec, X_LAG_COLUMNS
    from gvcsim.report_workbench import _comparison_chart, _name

    # The browser reproduction: only L2.X, all eight controls lagged by one year, default fixed effects.
    spec = ModelSpec((2,), tuple((key, 1) for key in CONTROLS), DEFAULT_SPEC.fixed_effects)
    name = workbench.experiment_label(spec)
    assert len(name) > 120 and name.endswith("贸易开放度改为 L1.贸易开放度）")
    coefficient = {"coef": 0.003, "ci_low": -0.002, "ci_high": 0.008}
    table = {
        "step": 14,
        "outcome": "network",
        "columns": [
            {
                "name": name,
                "spec": spec,
                "run": {
                    "design": {"outcome": "network", "depvar_kind": "network"},
                    "result": {
                        "coefs": [{"name": X_LAG_COLUMNS[2], **coefficient}],
                        "n_obs": 120,
                        "sample_flow": {"years": [2016, 2022]},
                    },
                },
            }
        ],
    }
    markdown = "\n".join(_comparison_chart(table, "加权度"))
    (chart,) = [json.loads(block) for block in re.findall(r"```gvcsim-chart\n(.*?)\n```", markdown, re.S)]
    (item,) = chart["items"]
    assert item["label"] == "自定义（11 处改动）"
    assert item["sub"] == "仅 L2.X"
    assert [item[key] for key in ("value", "ci_low", "ci_high")] == pytest.approx([0.00003, -0.00002, 0.00008])
    assert f"- {_name(name)}：仅 L2.X；N = 120；年份 2016–2022。" in markdown
    assert "完整模型名" in chart["note"]


@pytest.mark.parametrize("kind,scale", [("share", 1.0), ("length", 0.01), ("position", 0.01), ("network", 0.01)])
def test_custom_report_chart_compares_native_effects_and_omits_invalid_models(kind, scale):
    from gvcsim.regression import workbench
    from gvcsim.regression.spec import DEFAULT_SPEC, ModelSpec, X_LAG_COLUMNS
    from gvcsim.report_workbench import custom_model_sections

    def column(name, spec, coefficient, **extra):
        coefs = [{"name": X_LAG_COLUMNS[lag], **coefficient} for lag in spec.x_lags]
        return {
            "name": name,
            "spec": spec,
            "run": {
                "design": {"outcome": "length", "depvar_kind": kind, "depvar_label": "同一个 Y"},
                "result": {
                    "coefs": coefs,
                    "cumulative": coefficient if len(spec.x_lags) > 1 else None,
                    "n_obs": 120,
                    "sample_flow": {"years": [2016, 2022]},
                    "depvar_within_std": 0.001,
                    **extra,
                },
            },
        }

    coefficient = {"coef": -2.0, "ci_low": -3.0, "ci_high": -1.0}
    literal = '模型``` <img src=x> | " & www.x.cn'
    columns = [
        column("默认模型", DEFAULT_SPEC, coefficient),
        column(
            literal,
            ModelSpec((1,), (), ()),
            {"coef": 0.0, "ci_low": -1.0, "ci_high": 1.0},
            n_obs=100,
            depvar_within_std=999,
        ),
        column("非连续项", ModelSpec((0, 2), (), ()), coefficient),
        column("停止推断", DEFAULT_SPEC, coefficient, support={"suppress_inference": True}),
        column("无合计", DEFAULT_SPEC, coefficient, cumulative=None),
        column("非有限区间", DEFAULT_SPEC, {**coefficient, "ci_high": float("nan")}),
        column("无估计", DEFAULT_SPEC, {**coefficient, "coef": None}),
        {"name": "失败", "spec": DEFAULT_SPEC, "run": "数据不可用"},
    ]
    table = {"step": 13, "outcome": "length", "baseline": "PLv_GVC", "columns": columns}
    markdown = "\n".join(custom_model_sections([table]))
    (chart,) = [json.loads(block) for block in re.findall(r"```gvcsim-chart\n(.*?)\n```", markdown, re.S)]
    assert chart["type"] == "diverging-bar" and chart["version"] == 1
    assert [item["label"] for item in chart["items"]] == ["默认模型", literal, "非连续项"]
    first, single, noncontiguous = chart["items"]
    assert [first[key] for key in ("value", "ci_low", "ci_high")] == pytest.approx([-2 * scale, -3 * scale, -scale])
    assert single["value"] == 0 and single["ci_low"] == -scale and single["ci_high"] == scale
    assert first["sub"] == "当期＋滞后合计"
    assert single["sub"] == "仅 L1.X"
    assert noncontiguous["sub"] == "X + L2.X 之和"
    assert "当期＋滞后合计；N = 120；年份 2016–2022" in markdown
    assert "仅 L1.X；N = 100" in markdown
    assert "标准差" not in chart["x_label"]
    assert "百分点" in chart["x_label"] if kind == "share" else "原始单位" in chart["note"]
    # The note names the Y's own unit: only a share is converted to points (step 13's index is a bare ratio).
    native = {"share": "份额转换为百分点", "length": "长度单位", "position": "位置指数是比值，无单位"}
    assert chart["note"].startswith(f"同一 Y 使用原始单位（{native.get(kind, '模拟分数单位')}），")
    if kind == "position":
        assert chart["x_label"].endswith("（比值，无单位）")
    assert markdown.count("不绘制对应模型") == 5
    assert workbench.SAMPLE_DIFFERS_NOTE in markdown
    # A column with one X term ("仅 L1.X" here) gets the note.
    assert workbench.CURRENT_X_ONLY_NOTE in markdown
    assert workbench.CURRENT_X_ONLY_NOTE not in "\n".join(custom_model_sections([{**table, "columns": [columns[0]]}]))
    current_only = {**table, "columns": [columns[0], column("只放当期 X", ModelSpec((0,), (), ()), coefficient)]}
    assert workbench.CURRENT_X_ONLY_NOTE in "\n".join(custom_model_sections([current_only]))
    assert markdown.index("| 变量 |") < markdown.index("```gvcsim-chart")
    # No empty chart or synthetic zero when every model is unavailable.
    unavailable = "\n".join(custom_model_sections([{**table, "columns": columns[3:]}]))
    assert "```gvcsim-chart" not in unavailable and unavailable.count("不绘制对应模型") == 5


def test_generated_report_uses_unified_system_report_title(tmp_path, monkeypatch):
    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    markdown = build(_complete(), "同学").markdown
    assert markdown.startswith("# 基于全球生产网络的国际供应链冲击虚拟仿真实验报告\n")
    assert "# GVC 指标与关税实验报告" not in markdown


def test_material_gate_and_report_generate_reject_non_string_identifiers_and_boolean_years(
    teaching_db, tmp_path, monkeypatch
):
    from fastapi.testclient import TestClient

    from gvcsim.api import app
    from gvcsim.classroom import db

    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)

    # Step 1: non-string row/column/table and boolean/string year.
    for patch in (
        {"row": 123},
        {"column": "   "},
        {"table": 456},
        {"year": True},
        {"year": "2020"},
    ):
        s = _complete()
        s["steps"]["1"]["data"]["observation"].update(patch)
        assert [b["step"] for b in check_material_gate(s)] == [1], patch

    # Steps 2–5: non-string identifiers, non-empty invalid industry, or boolean year.
    for patch, obs_patch in (
        ({"compared": [123]}, {}),
        ({"compared": ["   "]}, {}),
        ({"metric": 123}, {"metric": 123}),
        ({}, {"entity": 123}),
        ({}, {"country": 123}),
        ({}, {"unit": 123}),
        ({}, {"release": "   "}),
        ({}, {"scope": 123}),
        ({}, {"industry": 123}),
        ({}, {"year": True}),
    ):
        s = _complete()
        s["steps"]["2"]["data"].update(patch)
        s["steps"]["2"]["data"]["observations"][0].update(obs_patch)
        assert [b["step"] for b in check_material_gate(s)] == [2], (patch, obs_patch)

    # Steps 6–8: non-string identifiers (including metric=123), invalid industry, or boolean year.
    for patch, obs_patch in (
        ({"compared": [123, "USA"]}, {}),
        ({"compared": ["CHN", "   "]}, {}),
        ({}, {"metric": 123}),
        ({}, {"entity": 123}),
        ({}, {"country": 123}),
        ({}, {"unit": "   "}),
        ({}, {"release": 123}),
        ({}, {"scope": 123}),
        ({}, {"year": False}),
        ({}, {"industry": 123}),
        ({}, {"scope": "country-industry", "industry": 123}),
        ({}, {"scope": "country-industry", "industry": "   "}),
    ):
        s = _complete()
        s["steps"]["6"]["data"].update(patch)
        for item in s["steps"]["6"]["data"]["observations"]:
            item.update(obs_patch)
        assert [b["step"] for b in check_material_gate(s)] == [6], (patch, obs_patch)

    # Step 9: non-string identifiers or boolean year.
    for patch, obs_patch in (
        ({"compared": [123, "USA"]}, {}),
        ({}, {"metric": 123}),
        ({}, {"entity": "   "}),
        ({}, {"country": 123}),
        ({}, {"industry": 123}),
        ({}, {"unit": 123}),
        ({}, {"release": 123}),
        ({}, {"year": True}),
    ):
        s = _complete()
        s["steps"]["9"]["data"].update(patch)
        for item in s["steps"]["9"]["data"]["observations"]:
            item.update(obs_patch)
        assert [b["step"] for b in check_material_gate(s)] == [9], (patch, obs_patch)

    # End-to-end HTTP check: POST /api/classroom/report/generate with metric=123 returns 409, never 500.
    bad_metric_session = _complete()
    for item in bad_metric_session["steps"]["6"]["data"]["observations"]:
        item["metric"] = 123
    db.save_session("student", bad_metric_session)
    client = TestClient(app)
    token = client.post("/api/auth/login", json={"username": "student", "password": "gvclab2026"}).json()["token"]
    resp = client.post(
        "/api/classroom/report/generate",
        headers={"Authorization": f"Bearer {token}"},
        json={"expected_report_updated_at": None},
    )
    assert resp.status_code == 409
    assert [item["step"] for item in resp.json()["detail"]["blocked"]] == [6]

    # Defensive guard in report_observed when a chart has only reference bars or empty line points.
    defensive_materials = [
        {
            "step": 6,
            "data": {"compared": ["CHN", "USA"]},
            "observations": [{"source": "explicit-indicator-comparison", "metric": "FVA_share"}],
            "charts": [
                {
                    "version": 1,
                    "type": "bar",
                    "title": "t",
                    "y_label": "%",
                    "_unit": "%",
                    "items": [{"label": "全球中位数", "value": 10.0, "reference": True}],
                },
                {
                    "version": 1,
                    "type": "line",
                    "title": "t2",
                    "x_label": "年份",
                    "y_label": "%",
                    "_unit": "%",
                    "series": [{"label": "CHN", "points": []}],
                },
            ],
        }
    ]
    rendered = "\n".join(report_observed._observed_evidence_section(_complete(), defensive_materials))
    assert "### 步骤 6" in rendered


def test_step10_gate_bounds_w_and_tau_and_decimal_quantize_never_raises_invalid_operation(
    teaching_db, tmp_path, monkeypatch
):
    from fastapi.testclient import TestClient

    from gvcsim import report_render
    from gvcsim.api import app
    from gvcsim.classroom import db

    _artifacts(tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)

    for bad_obs in (
        {"teaching_export_share_w": 1e15, "teaching_tariff_rate_tau": 1e15, "teaching_tariff_exposure": 1e30},
        {"teaching_export_share_w": 1.01, "teaching_tariff_rate_tau": 0.1, "teaching_tariff_exposure": 0.101},
        {"teaching_export_share_w": 0.2, "teaching_tariff_rate_tau": 10.01, "teaching_tariff_exposure": 2.002},
        {"teaching_export_share_w": -0.01, "teaching_tariff_rate_tau": 0.1, "teaching_tariff_exposure": -0.001},
        {"year": True},
        {"industry": 123},
    ):
        s = _complete()
        if bad_obs.get("year") is True:
            s["steps"]["10"]["data"]["teaching_year"] = 1
        s["steps"]["10"]["data"]["teaching_observation"].update(bad_obs)
        assert [b["step"] for b in check_material_gate(s)] == [10], bad_obs

    # Boundary values w in [0, 1] and tau in [0, 10] pass Step 10 gate.
    for w, tau in ((0.0, 0.0), (1.0, 10.0)):
        s = _complete()
        s["steps"]["10"]["data"]["teaching_observation"].update(
            teaching_export_share_w=w,
            teaching_tariff_rate_tau=tau,
            teaching_tariff_exposure=w * tau,
        )
        assert check_material_gate(s) == []

    # End-to-end HTTP check: w=1e15, tau=1e15, x=1e30 returns 409, never 500.
    huge_step10 = _complete()
    huge_step10["steps"]["10"]["data"]["teaching_observation"].update(
        teaching_export_share_w=1e15,
        teaching_tariff_rate_tau=1e15,
        teaching_tariff_exposure=1e30,
    )
    db.save_session("student", huge_step10)
    client = TestClient(app)
    token = client.post("/api/auth/login", json={"username": "student", "password": "gvclab2026"}).json()["token"]
    resp = client.post(
        "/api/classroom/report/generate",
        headers={"Authorization": f"Bearer {token}"},
        json={"expected_report_updated_at": None},
    )
    assert resp.status_code == 409
    assert [item["step"] for item in resp.json()["detail"]["blocked"]] == [10]

    # Direct Decimal.quantize paths with _EXACT never raise InvalidOperation on extreme finite floats.
    assert report_render._fixed(1e35, 2).endswith(".00")
    w_text, x_text = report_render.worked_numbers(1e15, 1e15, 1e30)
    assert w_text and x_text
    assert "模拟分数单位" in report_render._example_size("network", 1e40)
    assert "." in report_render._example_size("share", 1e35)
