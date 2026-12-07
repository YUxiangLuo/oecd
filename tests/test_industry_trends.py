"""Unit, cache-safety, and HTTP integration tests for observed & teaching industry trends."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from gvcsim import artifacts, config, data_routes, industry_trends
from gvcsim.api import app
from gvcsim.regression import service as regression_service
from gvcsim.regression import teaching


def _client(teaching_db, username: str = "student", password: str = "gvclab2026") -> TestClient:
    client = TestClient(app)
    login = client.post("/api/auth/login", json={"username": username, "password": password})
    assert login.status_code == 200, login.text
    client.headers.update({"Authorization": f"Bearer {login.json()['token']}"})
    return client


def _synthetic_observed_panel(
    years: tuple[int, ...] = (2016, 2017, 2018, 2019, 2020),
) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Small synthetic panel with weighted-ratio, negative-SVA, zero-export, idle, ROW, and USA edge cases."""
    panel_rows: list[dict[str, object]] = []
    exp_rows: list[dict[str, object]] = []
    countries = ("CHN", "VNM", "DEU", "USA", "ROW")
    industries = ("C26", "C29", "H51", "J62_63", "T")

    for country in countries:
        for ind in industries:
            for idx, year in enumerate(years):
                is_zero_export = ind == "T"
                is_idle = country == "VNM" and ind == "H51"
                is_neg_sva = country == "DEU" and ind == "H51" and year == years[-1]

                if is_zero_export:
                    ge = 0.0
                    fva = 0.0
                    sva = 10.0 if not is_idle else 0.0
                    gvcc = 0.0
                    plv = np.nan
                    wd = 0.0
                    us_exp = 0.0
                elif is_idle:
                    ge = 0.0
                    fva = 0.0
                    sva = 0.0
                    gvcc = 0.0
                    plv = 9.99  # Idle row should be ignored by global PLv_GVC median
                    wd = 0.0
                    us_exp = 0.0
                else:
                    scale = {"CHN": 1000.0, "VNM": 100.0, "DEU": 500.0, "USA": 800.0, "ROW": 400.0}[country]
                    growth = 1.0 + (0.10 if ind == "C26" else 0.05) * idx
                    ge = scale * growth
                    fva_ratio = {"CHN": 0.20, "VNM": 0.40, "DEU": 0.25, "USA": 0.10, "ROW": 0.50}[country] - 0.01 * idx
                    fva = ge * fva_ratio
                    sva = -50.0 if is_neg_sva else scale * 1.5
                    gvcc = -5.0 if is_neg_sva else sva * (0.12 if ind.startswith("C") else 0.04)
                    plv = {"CHN": 4.0, "VNM": 4.5, "DEU": 3.5, "USA": 3.2, "ROW": 7.0}[country] + 0.05 * idx
                    wd = scale * 2.0 * (1.0 + 0.04 * idx)
                    if country == "USA":
                        us_exp = 0.0
                    elif country == "CHN":
                        us_exp = 0.25 - 0.02 * idx
                    elif country == "VNM":
                        us_exp = 0.10 + 0.03 * idx
                    elif country == "DEU":
                        us_exp = 0.15
                    else:
                        us_exp = 0.90  # ROW outlier that must be excluded

                panel_rows.append(
                    {
                        "country": country,
                        "industry": ind,
                        "year": year,
                        "gross_exports": ge,
                        "FVA": fva,
                        "SVA": sva,
                        "3b_VA_GVC_C": gvcc,
                        "FVA_share": (fva / ge) if ge > 0 else np.nan,
                        "3b_VA_GVC_C_share": (gvcc / sva) if sva > 0 else np.nan,
                        "PLv_GVC": plv,
                        "weighted degree": wd,
                    }
                )
                exp_rows.append(
                    {
                        "country": country,
                        "sector": ind,
                        "imposer": "USA",
                        "year": year,
                        "export_exposure": us_exp,
                    }
                )
    return pd.DataFrame(panel_rows), pd.DataFrame(exp_rows)


def _synthetic_teaching_panel() -> pd.DataFrame:
    """Build a valid v13 teaching panel via build_teaching_panel over 6 economies × 4 industries."""
    countries = ("AAA", "BBB", "CCC", "DDD", "EEE", "FFF")
    industries = ("C26", "C29", "J62_63", "K")
    source_rows = []
    for c_idx, country in enumerate(countries):
        for i_idx, ind in enumerate(industries, 1):
            for year in range(2016, 2021):
                source_rows.append(
                    {
                        "country": country,
                        "industry": ind,
                        "entity_id": f"{country}_{ind}",
                        "year": year,
                        "log_gdp_proxy": 10.0 + c_idx * 0.2,
                        "gross_exports": 100.0 * i_idx + year - 2016,
                        "FVA_share": 0.15 + i_idx * 0.02 + c_idx * 0.01,
                        "3b_VA_GVC_C_share": 0.08 + i_idx * 0.01,
                        "PLv_GVC": 3.0 + i_idx * 0.2,
                        "betweenesscentrality": 200.0 + i_idx * 10,
                        "weighted degree": 1500.0 + i_idx * 50,
                        "weighted indegree": 700.0 + i_idx * 25,
                        "weighted outdegree": 800.0 + i_idx * 25,
                    }
                )
    source = pd.DataFrame(source_rows)
    exp = source[["country", "industry", "year"]].rename(columns={"industry": "sector"}).copy()
    exp["imposer"] = "USA"
    exp["export_exposure"] = exp["sector"].map({"C26": 0.50, "C29": 0.20, "J62_63": 0.30, "K": 0.10})
    exp["bilateral_exports"] = 0.0
    goods_flows = []
    for c_idx, country in enumerate(countries):
        surplus = (15000.0, 2000.0, -500.0)[c_idx % 3]
        goods_flows.append(
            {
                "country": country,
                "sector": "C10T12",
                "imposer": "USA",
                "year": 2016,
                "export_exposure": 0.5,
                "bilateral_exports": 20000.0,
            }
        )
        goods_flows.append(
            {
                "country": "USA",
                "sector": "C10T12",
                "imposer": country,
                "year": 2016,
                "export_exposure": 0.1,
                "bilateral_exports": 20000.0 - surplus,
            }
        )
    exposure = pd.concat([exp, pd.DataFrame(goods_flows)], ignore_index=True)
    return teaching.build_teaching_panel(source, exposure)


def test_observed_global_export_exposure_excludes_row_and_usa_and_uses_weighted_ratio():
    panel, exp = _synthetic_observed_panel()
    result = industry_trends.compute_observed_industry_trends(
        panel, exp, country="GLOBAL", metric="export_exposure_usa", post_window="pre_covid"
    )
    assert result["data_kind"] == "observed_oecd_icio"
    assert result["scope"] == "global_named"
    assert result["pre_years"] == [2016, 2017]
    assert result["post_years"] == [2018, 2019]
    assert result["pre_covid_supported"] is True
    assert result["excluded_countries"] == ["ROW", "USA"]
    assert result["included_country_count"] == 3  # CHN, VNM, DEU only

    by_ind = {row["industry"]: row for row in result["industries"]}
    # Verify weighted ratio for C26 in 2016 (excludes USA and ROW):
    # CHN: 1000 * 0.25 = 250; VNM: 100 * 0.10 = 10; DEU: 500 * 0.15 = 75 -> 335 / 1600 = 0.209375
    c26_2016 = next(p["value"] for p in by_ind["C26"]["series"] if p["year"] == 2016)
    assert c26_2016 == pytest.approx(335.0 / 1600.0)
    assert by_ind["T"]["rank_value"] is None
    assert by_ind["T"]["excluded_reason"] == "无出口"
    assert json.dumps(result, allow_nan=False)


def test_observed_usa_export_exposure_returns_unavailable_reason_not_zeros():
    panel, exp = _synthetic_observed_panel()
    result = industry_trends.compute_observed_industry_trends(
        panel, exp, country="USA", metric="export_exposure_usa", post_window="pre_covid"
    )
    assert result["unavailable_reason"] is not None
    assert "美国" in result["unavailable_reason"]
    assert result["industries"] == []
    assert result["default_trend_industries"] == []


def test_observed_honest_aggregations_negative_sva_and_idle_exclusion():
    panel, exp = _synthetic_observed_panel()

    # FVA_share global = sum(FVA)/sum(GE) across 4 named economies (incl. USA, excl. ROW)
    fva = industry_trends.compute_observed_industry_trends(
        panel, exp, country="GLOBAL", metric="FVA_share", post_window="full"
    )
    assert fva["excluded_countries"] == ["ROW"]
    assert fva["included_country_count"] == 4
    # Negative SVA in DEU·H51 (2020) does NOT affect FVA_share or export_exposure_usa (weighted by gross_exports > 0)
    assert fva["summary"]["negative_sva_count"] == 0
    assert fva["summary"]["negative_sva_notes"] == []
    assert all(row["has_negative_sva"] is False for row in fva["industries"])
    exp_full = industry_trends.compute_observed_industry_trends(
        panel, exp, country="DEU", metric="export_exposure_usa", post_window="full"
    )
    assert exp_full["summary"]["negative_sva_count"] == 0
    assert exp_full["summary"]["negative_sva_notes"] == []
    assert all(row["has_negative_sva"] is False for row in exp_full["industries"])

    c26_fva_2016 = next(
        p["value"] for row in fva["industries"] if row["industry"] == "C26" for p in row["series"] if p["year"] == 2016
    )
    expected_fva_2016 = (1000 * 0.20 + 100 * 0.40 + 500 * 0.25 + 800 * 0.10) / (1000 + 100 + 500 + 800)
    assert c26_fva_2016 == pytest.approx(expected_fva_2016)

    # 3b_VA_GVC_C_share: DEU H51 has negative SVA in 2020 -> suppressed in full window for DEU, excluded from global denominator
    deu_gvc_full = industry_trends.compute_observed_industry_trends(
        panel, exp, country="DEU", metric="3b_VA_GVC_C_share", post_window="full"
    )
    deu_h51 = next(row for row in deu_gvc_full["industries"] if row["industry"] == "H51")
    assert deu_h51["rank_value"] is None
    assert deu_h51["has_negative_sva"] is True
    assert "负" in str(deu_h51["excluded_reason"])
    assert deu_gvc_full["summary"]["negative_sva_count"] == 1
    assert deu_gvc_full["summary"]["negative_sva_notes"] == ["DEU·H51 (2020)"]

    # Same DEU H51 is valid in pre_covid (2018-2019), before the 2020 negative SVA: no false negative-SVA notes!
    deu_gvc_pre = industry_trends.compute_observed_industry_trends(
        panel, exp, country="DEU", metric="3b_VA_GVC_C_share", post_window="pre_covid"
    )
    deu_h51_pre = next(row for row in deu_gvc_pre["industries"] if row["industry"] == "H51")
    assert deu_h51_pre["rank_value"] is not None
    assert deu_h51_pre["has_negative_sva"] is False
    assert deu_gvc_pre["summary"]["negative_sva_count"] == 0
    assert deu_gvc_pre["summary"]["negative_sva_notes"] == []

    # PLv_GVC global median ignores idle VNM·H51 (9.99) and ROW (7.0): median of CHN(4.0), DEU(3.5), USA(3.2) = 3.5
    plv = industry_trends.compute_observed_industry_trends(
        panel, exp, country="GLOBAL", metric="PLv_GVC", post_window="pre_covid"
    )
    h51_plv_2016 = next(
        p["value"] for row in plv["industries"] if row["industry"] == "H51" for p in row["series"] if p["year"] == 2016
    )
    assert h51_plv_2016 == pytest.approx(3.5)

    # gross_exports & weighted_degree use pct_change as rank_value
    ge = industry_trends.compute_observed_industry_trends(
        panel, exp, country="CHN", metric="gross_exports", post_window="pre_covid"
    )
    assert ge["delta_unit"] == "pct_change"
    c26_ge = next(row for row in ge["industries"] if row["industry"] == "C26")
    assert c26_ge["rank_value"] == c26_ge["pct_change"]
    assert c26_ge["pct_change"] > 0

    wd = industry_trends.compute_observed_industry_trends(
        panel, exp, country="CHN", metric="weighted_degree", post_window="full"
    )
    t_wd = next(row for row in wd["industries"] if row["industry"] == "T")
    assert t_wd["excluded_reason"] == "无中间品流动"


def test_observed_short_year_windows_and_nan_inf_sanitization():
    # 3-year and 2-year releases should never produce empty pre/post windows
    panel3, exp3 = _synthetic_observed_panel(years=(2017, 2018, 2019))
    res3 = industry_trends.compute_observed_industry_trends(
        panel3, exp3, country="CHN", metric="gross_exports", post_window="pre_covid"
    )
    assert res3["pre_years"] == [2017, 2018]
    assert res3["post_years"] == [2019]
    assert res3["pre_covid_supported"] is False

    panel2, exp2 = _synthetic_observed_panel(years=(2018, 2019))
    res2 = industry_trends.compute_observed_industry_trends(
        panel2, exp2, country="CHN", metric="gross_exports", post_window="pre_covid"
    )
    assert res2["pre_years"] == [2018]
    assert res2["post_years"] == [2019]
    assert res2["pre_covid_supported"] is False

    # Inject Inf and NaN and ensure strict JSON serialization succeeds
    panel_dirty, exp_dirty = _synthetic_observed_panel()
    panel_dirty.loc[(panel_dirty["country"] == "CHN") & (panel_dirty["industry"] == "C29"), "PLv_GVC"] = np.inf
    dirty = industry_trends.compute_observed_industry_trends(
        panel_dirty, exp_dirty, country="CHN", metric="PLv_GVC", post_window="full"
    )
    c29 = next(row for row in dirty["industries"] if row["industry"] == "C29")
    assert c29["rank_value"] is None
    assert json.dumps(dirty, allow_nan=False)

    # Non-preferred sector codes still populate default_trend_industries dynamically
    panel_custom = panel_dirty.copy()
    panel_custom["industry"] = panel_custom["industry"].replace({"C26": "C10T12", "C29": "C16", "J62_63": "K"})
    custom = industry_trends.compute_observed_industry_trends(
        panel_custom, None, country="CHN", metric="gross_exports", post_window="pre_covid"
    )
    assert len(custom["default_trend_industries"]) >= 3


def test_observed_rejects_invalid_parameters():
    panel, exp = _synthetic_observed_panel()
    with pytest.raises(industry_trends.InvalidTrendParameterError):
        industry_trends.compute_observed_industry_trends(panel, exp, country="ROW")
    with pytest.raises(industry_trends.InvalidTrendParameterError):
        industry_trends.compute_observed_industry_trends(panel, exp, country="NO_SUCH_COUNTRY")
    with pytest.raises(industry_trends.InvalidTrendParameterError):
        industry_trends.compute_observed_industry_trends(panel, exp, metric="invalid_metric")  # type: ignore[arg-type]
    with pytest.raises(industry_trends.InvalidTrendParameterError):
        industry_trends.compute_observed_industry_trends(panel, exp, post_window="bad")  # type: ignore[arg-type]


def test_observed_cache_bound_to_release_and_clears_and_guards_mid_read_swap(tmp_path: Path, monkeypatch):
    panel, exp = _synthetic_observed_panel()
    panel_path = tmp_path / "panel_industry.csv"
    exp_path = tmp_path / "tariff_exposure_lookup.csv"
    dataset_path = tmp_path / "dataset.json"
    panel.to_csv(panel_path, index=False)
    exp.to_csv(exp_path, index=False)
    dataset_path.write_text('{"release_id":"' + "1" * 32 + '"}', encoding="utf-8")

    current_release = {"id": "1" * 32}
    monkeypatch.setattr(artifacts, "release_identity", lambda _p=None: current_release["id"])

    calls = 0
    real_compute = industry_trends.compute_observed_industry_trends

    def spy_compute(*args, **kwargs):
        nonlocal calls
        calls += 1
        return real_compute(*args, **kwargs)

    monkeypatch.setattr(industry_trends, "compute_observed_industry_trends", spy_compute)
    artifacts.clear_artifact_caches()

    first = industry_trends.get_observed_industry_trends(
        "CHN", "export_exposure_usa", "pre_covid", processed_dir=tmp_path
    )
    second = industry_trends.get_observed_industry_trends(
        "CHN", "export_exposure_usa", "pre_covid", processed_dir=tmp_path
    )
    assert first == second
    assert calls == 1  # Hit release-bound LRU cache

    # Changing release_id invalidates cache cleanly
    current_release["id"] = "2" * 32
    industry_trends.get_observed_industry_trends("CHN", "export_exposure_usa", "pre_covid", processed_dir=tmp_path)
    assert calls == 2

    # Clearing artifact caches clears industry trends cache too
    artifacts.clear_artifact_caches()
    industry_trends.get_observed_industry_trends("CHN", "export_exposure_usa", "pre_covid", processed_dir=tmp_path)
    assert calls == 3

    # Mid-read release swap fails closed with ArtifactContractError
    artifacts.clear_artifact_caches()
    release_reads = iter(["3" * 32, "4" * 32])
    monkeypatch.setattr(artifacts, "release_identity", lambda _p=None: next(release_reads))
    with pytest.raises(artifacts.ArtifactContractError):
        industry_trends.get_observed_industry_trends("CHN", "export_exposure_usa", "pre_covid", processed_dir=tmp_path)


def test_teaching_industry_trends_goods_vs_services_and_country_filter():
    panel = _synthetic_teaching_panel()

    full = teaching.industry_trends(panel)
    assert full["version"] == teaching.VERSION
    assert full["data_kind"] == "simulated_teaching_v13"
    assert full["industry_scope"] == "taxed_countries"
    assert full["country"] is None
    assert set(full["sector_group_trends"]) == set(teaching.OUTCOMES)
    assert set(full["sector_group_trends"]["trade"]) == {
        "wave1_goods",
        "wave1_services",
        "wave2_goods",
        "wave2_services",
        "untaxed_goods",
        "untaxed_services",
    }
    # C26 (w=0.50) has higher X than C29 (w=0.20), and both exceed exempt services (J62_63, K with X=0)
    ordered_codes = [row["industry"] for row in full["industries"]]
    assert ordered_codes[:2] == ["C26", "C29"]
    assert set(ordered_codes[2:]) == {"J62_63", "K"}
    for row in full["industries"]:
        if row["group"] == "services":
            assert row["mean_x_last"] == 0.0
    # Taxed goods decline more than exempt services on trade/production/length/network (all negative betas)
    assert full["summary"]["trade"]["goods_minus_services_last"] < 0
    assert full["summary"]["production"]["goods_minus_services_last"] < 0
    assert json.dumps(full, allow_nan=False)

    # Single-country filter: Wave 1 (AAA, start_year=2018)
    aaa = teaching.industry_trends(panel, country="aaa")
    assert aaa["country"] == "AAA"
    assert aaa["country_wave"] == 1
    assert aaa["country_taxed"] is True
    assert aaa["country_start_year"] == 2018
    assert aaa["pre_years"] == [2016, 2017]
    assert aaa["post_years"] == [2018, 2019, 2020]
    assert aaa["industry_scope"] == "country"
    assert set(aaa["sector_group_trends"]["trade"]) == {"country_goods", "country_services"}
    assert len(aaa["industries"]) == 4

    # Single-country filter: Wave 2 (BBB, start_year=2019 -> post_years=[2019, 2020], NOT 2018)
    bbb = teaching.industry_trends(panel, country="BBB")
    assert bbb["country"] == "BBB"
    assert bbb["country_wave"] == 2
    assert bbb["country_taxed"] is True
    assert bbb["country_start_year"] == 2019
    assert bbb["pre_years"] == [2016, 2017]
    assert bbb["post_years"] == [2019, 2020]
    bbb_c26 = next(row for row in bbb["industries"] if row["industry"] == "C26")
    bbb_c26_df = panel.loc[(panel["country"] == "BBB") & (panel["industry"] == "C26")]
    expected_pre = float(bbb_c26_df.loc[bbb_c26_df["year"].isin([2016, 2017]), teaching.Y_COLUMNS["trade"]].mean())
    expected_post = float(bbb_c26_df.loc[bbb_c26_df["year"].isin([2019, 2020]), teaching.Y_COLUMNS["trade"]].mean())
    assert bbb_c26["outcomes"]["trade"]["pre_mean"] == pytest.approx(expected_pre)
    assert bbb_c26["outcomes"]["trade"]["post_mean"] == pytest.approx(expected_post)
    assert bbb_c26["outcomes"]["trade"]["delta_post"] == pytest.approx(expected_post - expected_pre)
    bbb_goods = panel.loc[(panel["country"] == "BBB") & panel["industry"].isin(["C26", "C29"])]
    bbb_goods_by_year = bbb_goods.groupby("year")[teaching.Y_COLUMNS["trade"]].mean()
    assert bbb["summary"]["trade"]["goods_delta_post"] == pytest.approx(
        float(bbb_goods_by_year.loc[[2019, 2020]].mean() - bbb_goods_by_year.loc[[2016, 2017]].mean())
    )

    # Single-country filter: Untaxed (CCC, wave=0 -> post_years=[], post_mean=None, delta_post=None, summary[*_post]=None)
    ccc = teaching.industry_trends(panel, country="CCC")
    assert ccc["country"] == "CCC"
    assert ccc["country_wave"] == 0
    assert ccc["country_taxed"] is False
    assert ccc["country_start_year"] is None
    assert ccc["pre_years"] == [2016, 2017]
    assert ccc["post_years"] == []
    for row in ccc["industries"]:
        for out_key, stats in row["outcomes"].items():
            assert stats["pre_mean"] is not None, (row["industry"], out_key)
            assert stats["post_mean"] is None, (row["industry"], out_key)
            assert stats["delta_post"] is None, (row["industry"], out_key)
            assert stats["last_value"] is not None, (row["industry"], out_key)
            assert stats["delta_last"] is not None, (row["industry"], out_key)
    for out_key, s_vals in ccc["summary"].items():
        assert s_vals["goods_delta_post"] is None, out_key
        assert s_vals["services_delta_post"] is None, out_key
        assert s_vals["goods_minus_services_post"] is None, out_key
        assert s_vals["goods_delta_last"] is not None, out_key
        assert s_vals["services_delta_last"] is not None, out_key
    assert json.dumps(bbb, allow_nan=False)
    assert json.dumps(ccc, allow_nan=False)

    # Rejected countries
    for bad in ("USA", "ROW", "ZZZ"):
        with pytest.raises(teaching.InvalidTeachingCountryError):
            teaching.industry_trends(panel, country=bad)


def test_teaching_industry_trends_service_cache_and_mid_read_guard(tmp_path: Path, monkeypatch):
    panel = _synthetic_teaching_panel()
    panel_path = tmp_path / "panel_teaching.csv"
    dataset_path = tmp_path / "dataset.json"
    panel.to_csv(panel_path, index=False)
    dataset_path.write_text('{"release_id":"' + "a" * 32 + '"}', encoding="utf-8")

    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    current_release = {"id": "a" * 32}
    monkeypatch.setattr(artifacts, "release_identity", lambda _p=None: current_release["id"])

    calls = 0
    real_fn = regression_service.industry_trends

    def spy_fn(*args, **kwargs):
        nonlocal calls
        calls += 1
        return real_fn(*args, **kwargs)

    monkeypatch.setattr(regression_service, "industry_trends", spy_fn)
    regression_service.clear_result_cache()

    r1 = regression_service.teaching_industry_trends()
    r2 = regression_service.teaching_industry_trends()
    assert r1 == r2 and calls == 1

    r_aaa = regression_service.teaching_industry_trends("AAA")
    assert r_aaa["country"] == "AAA" and calls == 2

    # Release change invalidates cache
    current_release["id"] = "b" * 32
    regression_service.teaching_industry_trends()
    assert calls == 3

    # Clear result cache clears industry trends cache
    regression_service.clear_result_cache()
    regression_service.teaching_industry_trends()
    assert calls == 4

    # Mid-read release swap raises ValueError
    regression_service.clear_result_cache()
    release_reads = iter(["c" * 32, "d" * 32])
    monkeypatch.setattr(artifacts, "release_identity", lambda _p=None: next(release_reads))
    with pytest.raises(ValueError, match="发生变化"):
        regression_service.teaching_industry_trends()


def test_http_endpoints_auth_validation_and_real_release_contracts(teaching_db, tmp_path: Path, monkeypatch):
    # Auth required on both endpoints
    anon = TestClient(app)
    assert anon.get("/api/indicators/industry-trends").status_code == 401
    assert anon.get("/api/regression/teaching-industries").status_code == 401

    client = _client(teaching_db)
    has_live_release = (config.PROCESSED_DIR / "panel_industry.csv").is_file()
    if not has_live_release:
        obs_panel, obs_exp = _synthetic_observed_panel()
        teach_panel = _synthetic_teaching_panel()
        obs_panel.to_csv(tmp_path / "panel_industry.csv", index=False)
        obs_exp.to_csv(tmp_path / "tariff_exposure_lookup.csv", index=False)
        teach_panel.to_csv(tmp_path / "panel_teaching.csv", index=False)
        (tmp_path / "dataset.json").write_text('{"release_id":"' + "a" * 32 + '"}', encoding="utf-8")
        monkeypatch.setattr(data_routes, "PROCESSED_DIR", tmp_path)
        monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)

    # Invalid parameters -> 422 (and never echo raw untrusted country input; enforce max_length=20)
    assert client.get("/api/indicators/industry-trends?country=ROW").status_code == 422
    bad_obs = client.get("/api/indicators/industry-trends?country=NOPE")
    assert bad_obs.status_code == 422
    assert "NOPE" not in str(bad_obs.json().get("detail", ""))
    assert client.get("/api/indicators/industry-trends?country=" + "A" * 21).status_code == 422
    assert client.get("/api/indicators/industry-trends?metric=bad_metric").status_code == 422
    assert client.get("/api/indicators/industry-trends?post_window=bad_window").status_code == 422
    assert client.get("/api/regression/teaching-industries?country=USA").status_code == 422
    assert client.get("/api/regression/teaching-industries?country=ROW").status_code == 422
    bad_teach = client.get("/api/regression/teaching-industries?country=NOPE")
    assert bad_teach.status_code == 422
    assert "NOPE" not in str(bad_teach.json().get("detail", ""))
    assert client.get("/api/regression/teaching-industries?country=" + "A" * 21).status_code == 422

    # Only run live artifact assertions when processed release artifacts are present
    if not has_live_release:
        return

    # Observed global export exposure (excludes ROW and USA; zero negative-SVA notes on export_exposure_usa)
    obs_global = client.get(
        "/api/indicators/industry-trends?country=GLOBAL&metric=export_exposure_usa&post_window=pre_covid"
    )
    assert obs_global.status_code == 200, obs_global.text
    g_body = obs_global.json()
    assert g_body["data_kind"] == "observed_oecd_icio"
    assert "ROW" in g_body["excluded_countries"]
    assert "USA" in g_body["excluded_countries"]
    assert g_body["pre_years"] == [2016, 2017]
    assert g_body["post_years"] == [2018, 2019]
    assert g_body["summary"]["valid_industries"] > 0
    assert g_body["summary"]["negative_sva_count"] == 0
    assert g_body["summary"]["negative_sva_notes"] == []
    assert json.dumps(g_body, allow_nan=False)

    # Observed USA export_exposure_usa returns clean unavailable_reason
    obs_usa = client.get("/api/indicators/industry-trends?country=USA&metric=export_exposure_usa")
    assert obs_usa.status_code == 200
    assert obs_usa.json()["unavailable_reason"] is not None
    assert obs_usa.json()["industries"] == []

    # Observed CHN across all 6 metrics
    for metric in industry_trends.ALLOWED_METRICS:
        resp = client.get(f"/api/indicators/industry-trends?country=CHN&metric={metric}&post_window=full")
        assert resp.status_code == 200, (metric, resp.text)
        body = resp.json()
        assert body["country"] == "CHN"
        assert body["metric"] == metric
        assert body["post_years"] == [2018, 2019, 2020]
        if metric != "3b_VA_GVC_C_share":
            assert body["summary"]["negative_sva_count"] == 0
        assert json.dumps(body, allow_nan=False)

    # Teaching industries default & single-country (Wave 1, Wave 2, and Untaxed)
    teach_all = client.get("/api/regression/teaching-industries")
    assert teach_all.status_code == 200, teach_all.text
    t_body = teach_all.json()
    assert t_body["version"] == teaching.VERSION
    assert t_body["data_kind"] == "simulated_teaching_v13"
    assert t_body["industry_scope"] == "taxed_countries"
    assert len(t_body["industries"]) >= 20
    assert set(t_body["sector_group_trends"]) == set(teaching.OUTCOMES)
    assert json.dumps(t_body, allow_nan=False)

    teach_chn = client.get("/api/regression/teaching-industries?country=CHN")
    assert teach_chn.status_code == 200, teach_chn.text
    tc_body = teach_chn.json()
    assert tc_body["country"] == "CHN"
    assert tc_body["industry_scope"] == "country"
    assert set(tc_body["sector_group_trends"]["trade"]) == {"country_goods", "country_services"}
    assert json.dumps(tc_body, allow_nan=False)

    countries_resp = client.get("/api/regression/teaching-countries")
    if countries_resp.status_code == 200:
        c_items = countries_resp.json().get("countries", [])
        wave2 = next((item["country"] for item in c_items if item.get("wave") == 2), None)
        untaxed = next((item["country"] for item in c_items if not item.get("taxed")), None)
        if wave2:
            w2_body = client.get(f"/api/regression/teaching-industries?country={wave2}").json()
            assert w2_body["post_years"] == [y for y in w2_body["years"] if y >= w2_body["country_start_year"]]
        if untaxed:
            u_body = client.get(f"/api/regression/teaching-industries?country={untaxed}").json()
            assert u_body["post_years"] == []
            assert all(row["outcomes"]["trade"]["post_mean"] is None for row in u_body["industries"])
            assert u_body["summary"]["trade"]["goods_delta_post"] is None


def test_http_endpoints_missing_artifacts_return_404(teaching_db, tmp_path: Path, monkeypatch):
    client = _client(teaching_db)
    monkeypatch.setattr(data_routes, "PROCESSED_DIR", tmp_path)
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    assert client.get("/api/indicators/industry-trends").status_code == 404
    assert client.get("/api/regression/teaching-industries").status_code == 404
