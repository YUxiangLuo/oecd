"""Observed OECD ICIO industry pre/post change trends (2016–2020, read-only).

Strictly separates observed OECD ICIO industry history from the simulated
step 10–14 teaching tariff panel. Uses release-bound, file-state-keyed caching
with no Python object-id keys and enforces honest aggregation (export/VA-weighted
ratios for shares, cross-economy medians for production lengths, ROW excluded).
"""

from __future__ import annotations

import math
import threading
from dataclasses import dataclass
from functools import lru_cache
from numbers import Real
from pathlib import Path
from typing import Any, Literal

import numpy as np
import pandas as pd

from gvcsim import artifacts, config, shocks
from gvcsim.file_identity import FileState, file_state

OBSERVED_DATA_KIND = "observed_oecd_icio"
OBSERVED_DISCLAIMER = (
    "数据来自 OECD ICIO（2023 版，2016–2020 现价），反映实际历史变动；"
    "混入了关税摩擦、汇率、全球需求周期与 2020 年疫情冲击，仅供描述性观察，不能直接当作关税因果效应。"
)
GLOBAL_SCOPE_KEY = "GLOBAL"
EXPOSURE_TARGET_MARKET = "USA"
PREFERRED_TREND_INDUSTRIES = ("C26", "C29", "C24", "J62_63")

ObservedMetric = Literal[
    "export_exposure_usa",
    "gross_exports",
    "FVA_share",
    "3b_VA_GVC_C_share",
    "PLv_GVC",
    "weighted_degree",
]
PostWindow = Literal["pre_covid", "full"]


class InvalidTrendParameterError(ValueError):
    """Client supplied an unsupported country, metric, or window parameter."""


@dataclass(frozen=True)
class MetricSpec:
    key: ObservedMetric
    label: str
    unit: str
    delta_unit: Literal["pp", "pct_change", "length"]
    column: str


_METRIC_SPECS: dict[ObservedMetric, MetricSpec] = {
    "export_exposure_usa": MetricSpec(
        key="export_exposure_usa",
        label="对美出口占比",
        unit="%",
        delta_unit="pp",
        column="export_exposure",
    ),
    "gross_exports": MetricSpec(
        key="gross_exports",
        label="总出口额",
        unit="百万美元",
        delta_unit="pct_change",
        column="gross_exports",
    ),
    "FVA_share": MetricSpec(
        key="FVA_share",
        label="外国增加值项占比",
        unit="%",
        delta_unit="pp",
        column="FVA_share",
    ),
    "3b_VA_GVC_C_share": MetricSpec(
        key="3b_VA_GVC_C_share",
        label="复杂 GVC 生产份额",
        unit="%",
        delta_unit="pp",
        column="3b_VA_GVC_C_share",
    ),
    "PLv_GVC": MetricSpec(
        key="PLv_GVC",
        label="前向 GVC 段长度",
        unit="长度单位",
        delta_unit="length",
        column="PLv_GVC",
    ),
    "weighted_degree": MetricSpec(
        key="weighted_degree",
        label="网络加权总度",
        unit="百万美元",
        delta_unit="pct_change",
        column="weighted degree",
    ),
}

ALLOWED_METRICS: tuple[ObservedMetric, ...] = tuple(_METRIC_SPECS)
ALLOWED_POST_WINDOWS: tuple[PostWindow, ...] = ("pre_covid", "full")


def is_goods_industry(code: str) -> bool:
    """ICIO goods sectors: agriculture (A), mining (B), and manufacturing (C)."""
    return bool(code) and code[0] in {"A", "B", "C"}


def industry_group(code: str) -> Literal["goods", "services"]:
    return "goods" if is_goods_industry(code) else "services"


def _finite_float(value: Any) -> float | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, Real):
        number = float(value)
        return number if math.isfinite(number) else None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def sanitize_json(value: Any) -> Any:
    """Recursively replace NaN/±Infinity with None so responses are strict JSON."""
    if isinstance(value, dict):
        return {k: sanitize_json(v) for k, v in value.items()}
    if isinstance(value, list):
        return [sanitize_json(item) for item in value]
    if isinstance(value, tuple):
        return [sanitize_json(item) for item in value]
    if isinstance(value, bool) or value is None or isinstance(value, (str, int)):
        return value
    if isinstance(value, Real):
        number = float(value)
        return number if math.isfinite(number) else None
    return value


def _resolve_windows(years: list[int], post_window: PostWindow) -> tuple[list[int], list[int], int | None, bool]:
    """Derive pre/post year windows dynamically from available release years."""
    ordered = sorted({int(y) for y in years})
    if len(ordered) < 2:
        raise ValueError("行业趋势至少需要两个年份")

    if 2020 in ordered and len(ordered) >= 4:
        pre_candidates = [y for y in ordered if y < 2018]
        post_candidates = [y for y in ordered if y >= 2018]
        pre_years = pre_candidates if pre_candidates else ordered[:2]
        post_full = post_candidates if post_candidates else ordered[2:]
        post_pre_covid = [y for y in post_full if y < 2020]
        if not post_pre_covid:
            post_pre_covid = post_full
        covid_year: int | None = 2020
    elif len(ordered) >= 4:
        pre_years = ordered[:2]
        post_full = ordered[2:]
        post_pre_covid = ordered[2:-1]
        covid_year = ordered[-1]
    elif len(ordered) == 3:
        pre_years = ordered[:2]
        post_full = ordered[2:]
        post_pre_covid = post_full
        covid_year = None
    else:
        pre_years = ordered[:1]
        post_full = ordered[1:]
        post_pre_covid = post_full
        covid_year = None

    pre_covid_supported = post_pre_covid != post_full
    post_years = post_pre_covid if post_window == "pre_covid" else post_full
    return pre_years, post_years, covid_year, pre_covid_supported


def _aggregate_year_value(frame: pd.DataFrame, metric: ObservedMetric) -> float | None:
    """Compute one year's honestly aggregated value over ``frame``."""
    if frame.empty:
        return None

    if metric == "gross_exports":
        values = pd.to_numeric(frame["gross_exports"], errors="coerce")
        finite = values[np.isfinite(values.to_numpy(dtype=float))]
        return _finite_float(finite.sum()) if len(finite) else None

    if metric == "weighted_degree":
        values = pd.to_numeric(frame["weighted degree"], errors="coerce")
        finite = values[np.isfinite(values.to_numpy(dtype=float))]
        return _finite_float(finite.sum()) if len(finite) else None

    if metric == "export_exposure_usa":
        ge = pd.to_numeric(frame["gross_exports"], errors="coerce").to_numpy(dtype=float)
        exp = pd.to_numeric(frame["export_exposure"], errors="coerce").to_numpy(dtype=float)
        valid = np.isfinite(ge) & np.isfinite(exp) & (ge > 0.0)
        if not valid.any():
            return None
        total_ge = float(ge[valid].sum())
        if total_ge <= 0.0:
            return None
        return _finite_float(float((exp[valid] * ge[valid]).sum()) / total_ge)

    if metric == "FVA_share":
        if len(frame) == 1 and "FVA" not in frame.columns:
            return _finite_float(pd.to_numeric(frame["FVA_share"], errors="coerce").iloc[0])
        ge = pd.to_numeric(frame["gross_exports"], errors="coerce").to_numpy(dtype=float)
        fva = pd.to_numeric(frame["FVA"], errors="coerce").to_numpy(dtype=float)
        valid = np.isfinite(ge) & np.isfinite(fva) & (ge > 0.0)
        if not valid.any():
            return None
        total_ge = float(ge[valid].sum())
        if total_ge <= 0.0:
            return None
        return _finite_float(float(fva[valid].sum()) / total_ge)

    if metric == "3b_VA_GVC_C_share":
        sva = pd.to_numeric(frame["SVA"], errors="coerce").to_numpy(dtype=float)
        if len(frame) == 1 and "3b_VA_GVC_C" not in frame.columns:
            if not (np.isfinite(sva[0]) and sva[0] > 0.0):
                return None
            return _finite_float(pd.to_numeric(frame["3b_VA_GVC_C_share"], errors="coerce").iloc[0])
        gvcc = pd.to_numeric(frame["3b_VA_GVC_C"], errors="coerce").to_numpy(dtype=float)
        valid = np.isfinite(sva) & np.isfinite(gvcc) & (sva > 0.0)
        if not valid.any():
            return None
        total_sva = float(sva[valid].sum())
        if total_sva <= 0.0:
            return None
        return _finite_float(float(gvcc[valid].sum()) / total_sva)

    # PLv_GVC: cross-economy median of non-idle finite readings (matches report_reference.py).
    plv = pd.to_numeric(frame["PLv_GVC"], errors="coerce").to_numpy(dtype=float)
    valid = np.isfinite(plv)
    if {"SVA", "weighted degree"} <= set(frame.columns):
        sva = pd.to_numeric(frame["SVA"], errors="coerce").to_numpy(dtype=float)
        wd = pd.to_numeric(frame["weighted degree"], errors="coerce").to_numpy(dtype=float)
        idle = (sva == 0.0) & (wd == 0.0)
        valid &= ~idle
    if not valid.any():
        return None
    return _finite_float(float(np.median(plv[valid])))


def _group_summary(
    work: pd.DataFrame,
    metric: ObservedMetric,
    pre_years: list[int],
    post_years: list[int],
) -> dict[str, float | None]:
    result: dict[str, float | None] = {}
    for group_name, mask in (
        ("goods", work["industry"].astype(str).map(is_goods_industry)),
        ("services", ~work["industry"].astype(str).map(is_goods_industry)),
    ):
        sub = work.loc[mask]
        pre_vals = [
            value
            for year in pre_years
            if (value := _aggregate_year_value(sub.loc[sub["year"] == year], metric)) is not None
        ]
        post_vals = [
            value
            for year in post_years
            if (value := _aggregate_year_value(sub.loc[sub["year"] == year], metric)) is not None
        ]
        pre_mean = _finite_float(float(np.mean(pre_vals))) if len(pre_vals) == len(pre_years) else None
        post_mean = _finite_float(float(np.mean(post_vals))) if len(post_vals) == len(post_years) else None
        delta = _finite_float(post_mean - pre_mean) if (pre_mean is not None and post_mean is not None) else None
        pct_change = (
            _finite_float(delta / pre_mean) if (delta is not None and pre_mean is not None and pre_mean > 0.0) else None
        )
        result[f"{group_name}_pre"] = pre_mean
        result[f"{group_name}_post"] = post_mean
        result[f"{group_name}_delta"] = delta
        result[f"{group_name}_pct_change"] = pct_change
    return result


def _excluded_reason_for(
    sub: pd.DataFrame,
    metric: ObservedMetric,
    pre_years: list[int],
    post_years: list[int],
    pre_mean: float | None,
    post_mean: float | None,
) -> str:
    window_rows = sub.loc[sub["year"].isin([*pre_years, *post_years])]
    if metric in {"export_exposure_usa", "FVA_share", "gross_exports"}:
        ge = pd.to_numeric(window_rows["gross_exports"], errors="coerce").to_numpy(dtype=float)
        if len(ge) == 0 or np.all(~np.isfinite(ge) | (ge <= 0.0)):
            return "无出口"
        if pre_mean is not None and pre_mean <= 0.0:
            return "基期无出口，无法计算变化率"
        if np.any(~np.isfinite(ge) | (ge <= 0.0)):
            return "部分年份无出口，未计入均值"
    if metric == "weighted_degree":
        wd = pd.to_numeric(window_rows["weighted degree"], errors="coerce").to_numpy(dtype=float)
        if len(wd) == 0 or np.all(~np.isfinite(wd) | (wd <= 0.0)):
            return "无中间品流动"
        if pre_mean is not None and pre_mean <= 0.0:
            return "基期为 0，无法计算变化率"
    if metric == "3b_VA_GVC_C_share":
        sva = pd.to_numeric(window_rows["SVA"], errors="coerce").to_numpy(dtype=float)
        if np.any(np.isfinite(sva) & (sva < 0.0)):
            return "存在增加值为负的年份，不计算比重"
        if len(sva) == 0 or np.all(~np.isfinite(sva) | (sva <= 0.0)):
            return "无增加值"
    if pre_mean is None or post_mean is None:
        return "无有效读数"
    return "无法计算"


def compute_observed_industry_trends(
    panel: pd.DataFrame,
    exposure_lookup: pd.DataFrame | None = None,
    *,
    country: str = GLOBAL_SCOPE_KEY,
    metric: ObservedMetric = "export_exposure_usa",
    post_window: PostWindow = "pre_covid",
) -> dict[str, Any]:
    """Compute observed OECD ICIO industry pre/post changes and annual series."""
    if metric not in _METRIC_SPECS:
        raise InvalidTrendParameterError(f"metric 必须是 {list(ALLOWED_METRICS)}")
    if post_window not in ALLOWED_POST_WINDOWS:
        raise InvalidTrendParameterError(f"post_window 必须是 {list(ALLOWED_POST_WINDOWS)}")

    spec = _METRIC_SPECS[metric]
    country_norm = country.strip().upper() if country else GLOBAL_SCOPE_KEY
    if not country_norm:
        country_norm = GLOBAL_SCOPE_KEY

    all_countries = set(panel["country"].astype(str).unique())
    has_row = "ROW" in all_countries
    named = panel.loc[panel["country"].astype(str) != "ROW"].copy()
    named["country"] = named["country"].astype(str)
    named["industry"] = named["industry"].astype(str)
    named["year"] = pd.to_numeric(named["year"], errors="coerce").astype(int)

    named_countries = sorted(named["country"].unique())
    if country_norm == "ROW":
        raise InvalidTrendParameterError("ROW 为其余经济体汇总账户，不作为单个经济体展示行业趋势")
    if country_norm != GLOBAL_SCOPE_KEY and country_norm not in named_countries:
        raise InvalidTrendParameterError("经济体不在当前数据范围内")

    years = sorted(int(y) for y in named["year"].unique())
    pre_years, post_years, covid_year, pre_covid_supported = _resolve_windows(years, post_window)
    scope: Literal["global_named", "country"] = "global_named" if country_norm == GLOBAL_SCOPE_KEY else "country"

    excluded_countries: list[str] = []
    if scope == "global_named":
        if has_row:
            excluded_countries.append("ROW")
        if metric == "export_exposure_usa" and EXPOSURE_TARGET_MARKET in named_countries:
            excluded_countries.append(EXPOSURE_TARGET_MARKET)

    # USA cannot export to itself: disclose clearly instead of rendering misleading zeros.
    if scope == "country" and country_norm == EXPOSURE_TARGET_MARKET and metric == "export_exposure_usa":
        return sanitize_json(
            {
                "data_kind": OBSERVED_DATA_KIND,
                "disclaimer": OBSERVED_DISCLAIMER,
                "country": country_norm,
                "scope": scope,
                "metric": spec.key,
                "metric_label": spec.label,
                "unit": spec.unit,
                "delta_unit": spec.delta_unit,
                "years": years,
                "pre_years": pre_years,
                "post_years": post_years,
                "post_window": post_window,
                "pre_covid_supported": pre_covid_supported,
                "covid_year": covid_year,
                "included_country_count": 1,
                "excluded_countries": [],
                "unavailable_reason": "美国是“对美出口占比”的目标市场，不向自身出口；请切换总出口额或 GVC 指标，或选择其他经济体。",
                "default_trend_industries": [],
                "summary": {
                    "goods_pre": None,
                    "goods_post": None,
                    "goods_delta": None,
                    "goods_pct_change": None,
                    "services_pre": None,
                    "services_post": None,
                    "services_delta": None,
                    "services_pct_change": None,
                    "valid_industries": 0,
                    "excluded_industries": int(named["industry"].nunique()),
                    "negative_sva_count": 0,
                    "negative_sva_notes": [],
                },
                "industries": [],
            }
        )

    if scope == "country":
        work = named.loc[named["country"] == country_norm].copy()
        included_country_count = 1
    else:
        if metric == "export_exposure_usa":
            work = named.loc[named["country"] != EXPOSURE_TARGET_MARKET].copy()
        else:
            work = named.copy()
        included_country_count = int(work["country"].nunique())

    if metric == "export_exposure_usa":
        if exposure_lookup is None:
            raise ValueError("缺少对美出口暴露度表，无法计算对美出口占比趋势")
        exp = exposure_lookup.loc[
            exposure_lookup["imposer"].astype(str) == EXPOSURE_TARGET_MARKET,
            ["country", "sector", "year", "export_exposure"],
        ].copy()
        exp["country"] = exp["country"].astype(str)
        exp["industry"] = exp["sector"].astype(str)
        exp["year"] = pd.to_numeric(exp["year"], errors="coerce").astype(int)
        work = work.drop(columns=["export_exposure"], errors="ignore").merge(
            exp[["country", "industry", "year", "export_exposure"]],
            on=["country", "industry", "year"],
            how="left",
            validate="one_to_one",
        )

    neg_sva_notes: list[str] = []
    neg_sva_count = 0
    neg_sva_industries: set[str] = set()
    if metric == "3b_VA_GVC_C_share" and "SVA" in work.columns:
        active_window = work.loc[work["year"].isin([*pre_years, *post_years])]
        sva_vals = pd.to_numeric(active_window["SVA"], errors="coerce")
        neg_rows = active_window.loc[sva_vals.lt(0.0), ["country", "industry", "year"]].sort_values(
            ["year", "country", "industry"]
        )
        neg_sva_count = int(len(neg_rows))
        neg_sva_industries = set(neg_rows["industry"].astype(str).unique())
        neg_sva_notes = [
            f"{row.country}·{row.industry} ({int(row.year)})" for row in neg_rows.head(10).itertuples(index=False)
        ]

    all_industries = sorted(named["industry"].unique())
    industry_rows: list[dict[str, Any]] = []
    for ind in all_industries:
        sub = work.loc[work["industry"] == ind]
        series: list[dict[str, Any]] = []
        by_year: dict[int, float | None] = {}
        for year in years:
            val = _aggregate_year_value(sub.loc[sub["year"] == year], metric)
            by_year[year] = val
            series.append({"year": year, "value": val})

        pre_vals = [value for y in pre_years if (value := by_year[y]) is not None]
        post_vals = [value for y in post_years if (value := by_year[y]) is not None]
        pre_mean = _finite_float(float(np.mean(pre_vals))) if len(pre_vals) == len(pre_years) else None
        post_mean = _finite_float(float(np.mean(post_vals))) if len(post_vals) == len(post_years) else None
        delta = _finite_float(post_mean - pre_mean) if (pre_mean is not None and post_mean is not None) else None
        pct_change = (
            _finite_float(delta / pre_mean) if (delta is not None and pre_mean is not None and pre_mean > 0.0) else None
        )

        if spec.delta_unit == "pct_change":
            rank_value = pct_change
        else:
            rank_value = delta

        excluded_reason: str | None = None
        if rank_value is None:
            excluded_reason = _excluded_reason_for(sub, metric, pre_years, post_years, pre_mean, post_mean)

        industry_rows.append(
            {
                "industry": ind,
                "group": industry_group(ind),
                "pre_mean": pre_mean,
                "post_mean": post_mean,
                "delta": delta,
                "pct_change": pct_change,
                "rank_value": rank_value,
                "series": series,
                "has_negative_sva": ind in neg_sva_industries,
                "excluded_reason": excluded_reason,
            }
        )

    valid_rows = [row for row in industry_rows if row["rank_value"] is not None]
    excluded_rows = [row for row in industry_rows if row["rank_value"] is None]
    valid_rows.sort(key=lambda row: (-abs(float(row["rank_value"])), str(row["industry"])))
    excluded_rows.sort(key=lambda row: str(row["industry"]))
    ordered_rows = [*valid_rows, *excluded_rows]

    valid_codes = {str(row["industry"]) for row in valid_rows}
    default_trend = [code for code in PREFERRED_TREND_INDUSTRIES if code in valid_codes]
    for row in valid_rows:
        if len(default_trend) >= 4:
            break
        code = str(row["industry"])
        if code not in default_trend:
            default_trend.append(code)

    group_stats = _group_summary(work, metric, pre_years, post_years)
    return sanitize_json(
        {
            "data_kind": OBSERVED_DATA_KIND,
            "disclaimer": OBSERVED_DISCLAIMER,
            "country": country_norm,
            "scope": scope,
            "metric": spec.key,
            "metric_label": spec.label,
            "unit": spec.unit,
            "delta_unit": spec.delta_unit,
            "years": years,
            "pre_years": pre_years,
            "post_years": post_years,
            "post_window": post_window,
            "pre_covid_supported": pre_covid_supported,
            "covid_year": covid_year,
            "included_country_count": included_country_count,
            "excluded_countries": excluded_countries,
            "unavailable_reason": None,
            "default_trend_industries": default_trend,
            "summary": {
                **group_stats,
                "valid_industries": len(valid_rows),
                "excluded_industries": len(excluded_rows),
                "negative_sva_count": neg_sva_count,
                "negative_sva_notes": neg_sva_notes,
            },
            "industries": ordered_rows,
        }
    )


_CACHE_LOCK = threading.RLock()


@lru_cache(maxsize=512)
def _observed_industry_trends_cached(
    root_text: str,
    release_id: str,
    dataset_state: FileState | None,
    panel_state: FileState,
    exposure_state: FileState | None,
    country: str,
    metric: ObservedMetric,
    post_window: PostWindow,
) -> dict[str, Any]:
    del dataset_state
    root = Path(root_text)
    panel_path = root / "panel_industry.csv"
    panel = artifacts.read_csv_artifact(panel_path)
    exposure_lookup: pd.DataFrame | None = None
    exposure_path = root / shocks.EXPOSURE_LOOKUP_FILE
    if exposure_state is not None:
        exposure_lookup = artifacts.read_csv_artifact(exposure_path)

    # Re-verify release and file states before returning so a symlink swap mid-read cannot mix releases.
    if artifacts.release_identity(root) != release_id or file_state(panel_path) != panel_state:
        raise artifacts.ArtifactContractError("课程数据在读取期间发生变化，请重试")
    if exposure_state is not None and file_state(exposure_path) != exposure_state:
        raise artifacts.ArtifactContractError("课程数据在读取期间发生变化，请重试")

    return compute_observed_industry_trends(
        panel,
        exposure_lookup,
        country=country,
        metric=metric,
        post_window=post_window,
    )


def clear_industry_trends_cache() -> None:
    with _CACHE_LOCK:
        _observed_industry_trends_cached.cache_clear()


def get_observed_industry_trends(
    country: str = GLOBAL_SCOPE_KEY,
    metric: ObservedMetric = "export_exposure_usa",
    post_window: PostWindow = "pre_covid",
    *,
    processed_dir: Path | None = None,
) -> dict[str, Any]:
    """Load, compute, and cache observed OECD ICIO industry trends bound to one release."""
    if metric not in _METRIC_SPECS:
        raise InvalidTrendParameterError(f"metric 必须是 {list(ALLOWED_METRICS)}")
    if post_window not in ALLOWED_POST_WINDOWS:
        raise InvalidTrendParameterError(f"post_window 必须是 {list(ALLOWED_POST_WINDOWS)}")

    country_norm = country.strip().upper() if country else GLOBAL_SCOPE_KEY
    if not country_norm:
        country_norm = GLOBAL_SCOPE_KEY
    if country_norm == "ROW":
        raise InvalidTrendParameterError("ROW 为其余经济体汇总账户，不作为单个经济体展示行业趋势")

    root = (processed_dir or config.PROCESSED_DIR).resolve()
    release_id = artifacts.release_identity(root)
    dataset_path = root / artifacts.DATASET_METADATA
    dataset_state = file_state(dataset_path) if dataset_path.is_file() else None
    panel_path = root / "panel_industry.csv"
    artifacts.validate_artifact(panel_path)
    panel_state = file_state(panel_path)

    exposure_state: FileState | None = None
    if metric == "export_exposure_usa" and country_norm != EXPOSURE_TARGET_MARKET:
        exposure_path = root / shocks.EXPOSURE_LOOKUP_FILE
        artifacts.validate_artifact(exposure_path)
        exposure_state = file_state(exposure_path)

    with _CACHE_LOCK:
        return _observed_industry_trends_cached(
            str(root),
            release_id,
            dataset_state,
            panel_state,
            exposure_state,
            country_norm,
            metric,
            post_window,
        )
