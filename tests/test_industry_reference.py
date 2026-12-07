import pandas as pd
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from gvcsim import artifacts, config, data_routes
from gvcsim.report_reference import country_reference, industry_reference


def _industry_csv(path, year=2020):
    rows = [
        (year, "CHN", "C26", 50.0),
        (year, "USA", "C26", 40.0),
        (year, "DEU", "C26", 30.0),
        (year, "JPN", "C26", 10.0),
        (year, "ROW", "C26", 999.0),
        (year, "CHN", "C27", 1.0),
        (year, "USA", "C27", 3.0),
        (year, "DEU", "C27", 2.0),
        (year, "JPN", "C27", None),
        # An industry with no flows anywhere: every economy ties at 0.
        (year, "CHN", "T", 0.0),
        (year, "USA", "T", 0.0),
        (year, "DEU", "T", 0.0),
    ]
    pd.DataFrame(rows, columns=["year", "country", "industry", "weighted degree"]).to_csv(
        path / f"indicators_industry_{year}.csv", index=False
    )


def test_industry_reference_compares_the_same_industry_across_economies(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    _industry_csv(tmp_path)
    rows = {row["industry"]: row for row in industry_reference("weighted degree", 2020, countries=("CHN", "USA"))}
    # ROW excluded; a missing reading is left out rather than counted as zero.
    assert rows["C26"]["n"] == 4 and rows["C27"]["n"] == 3
    assert rows["C26"]["median"] == pytest.approx(35.0)
    assert rows["C26"]["ranks"] == {"CHN": 1, "USA": 2}
    assert rows["C27"]["ranks"] == {"CHN": 3, "USA": 1}
    assert rows["C26"]["ties"] == {"CHN": 1, "USA": 1}
    assert (
        rows["T"]["ranks"] == {"CHN": 1, "USA": 1} and rows["T"]["ties"] == {"CHN": 3, "USA": 3} and rows["T"]["n"] == 3
    )
    (only,) = industry_reference("weighted degree", 2020, industry="C27")
    assert only["industry"] == "C27" and only["ranks"] == {}
    # An industry or metric with no readings, or a missing year, gives no reference instead of failing.
    assert industry_reference("weighted degree", 2020, industry="A01_02") == []
    assert industry_reference("no_such_metric", 2020) == []
    assert (
        industry_reference("country", 2020) == []
        and industry_reference("industry", 2020) == []
        and industry_reference("year", 2020) == []
    )
    assert industry_reference("weighted degree", 2019) == []


def test_industry_reference_flags_an_industry_with_no_output_instead_of_ranking_it(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    rows = [
        # LUX·A03 neither adds value nor trades intermediates: no output, not the lowest position.
        ("LUX", "A03", 0.0, 0.0),
        ("USA", "A03", 120.0, 3776.0),
        ("DEU", "A03", 40.0, 900.0),
        ("FRA", "A03", 60.0, 1500.0),
        # HKG·A03 has no output either, although not requested: it is not a 0 among the economies.
        ("HKG", "A03", 0.0, 0.0),
        # LUX·T adds value but buys and sells no intermediates (households as employers): a real 0, still ranked.
        ("LUX", "T", 173.0, 0.0),
        ("USA", "T", 900.0, 0.0),
    ]
    pd.DataFrame(rows, columns=["country", "industry", "SVA", "weighted degree"]).to_csv(
        tmp_path / "indicators_industry_2020.csv", index=False
    )
    by_industry = {
        row["industry"]: row for row in industry_reference("weighted degree", 2020, countries=("LUX", "USA"))
    }
    a03 = by_industry["A03"]
    # Economies with no output (requested or not) count neither in n, the quartiles and median nor in the ranks.
    assert a03["n"] == 3 and a03["ranks"] == {"USA": 1} and a03["ties"] == {"USA": 1}
    assert a03["median"] == pytest.approx(1500.0) and a03["p25"] == pytest.approx(1200.0)
    assert a03["no_output"] == ["LUX"]
    assert by_industry["T"]["ranks"] == {"LUX": 1, "USA": 1} and "no_output" not in by_industry["T"]
    # The report's per-industry medians (no countries requested) use the same economies.
    (plain,) = industry_reference("weighted degree", 2020, industry="A03")
    assert plain["n"] == 3 and plain["median"] == pytest.approx(1500.0) and "no_output" not in plain


def test_industry_distribution_endpoint_validates_years_and_countries(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    monkeypatch.setattr(data_routes, "processed_years", lambda: [2020])
    _industry_csv(tmp_path)
    response = data_routes.indicators_industry_distribution(
        metric="weighted degree", years="2020", industry="C26", countries="CHN,USA"
    )
    assert response["metric"] == "weighted degree"
    assert response["rows"] == [
        {
            "year": 2020,
            "industry": "C26",
            "n": 4,
            "p25": pytest.approx(25.0),
            "median": pytest.approx(35.0),
            "p75": pytest.approx(42.5),
            "ranks": {"CHN": 1, "USA": 2},
            "ties": {"CHN": 1, "USA": 1},
        }
    ]
    for kwargs, detail in (
        ({"years": "2019"}, "年份不在当前数据范围内"),
        ({"countries": "CHN,USA,DEU,JPN,KOR,FRA"}, "最多查询五个国家的排名"),
        ({"industry": "A01_02"}, "当前数据没有该指标的行业分布"),
        ({"years": "abc"}, "年份格式无效"),
        ({"years": ","}, "年份格式无效"),
    ):
        with pytest.raises(HTTPException) as error:
            data_routes.indicators_industry_distribution(
                metric="weighted degree", **{"years": "2020", "industry": None, "countries": "", **kwargs}
            )
        assert error.value.status_code == 422 and error.value.detail == detail

    # metric="year" is rejected with 422 instead of returning key-column distribution
    with pytest.raises(HTTPException) as year_metric_err:
        data_routes.indicators_industry_distribution(metric="year", years="2020", industry="C26", countries="CHN")
    assert year_metric_err.value.status_code == 422

    # Duplicate years and duplicate countries are deduplicated cleanly
    dedup = data_routes.indicators_industry_distribution(
        metric="weighted degree",
        years="2020,2020",
        industry="C26",
        countries="CHN,CHN,USA,USA,CHN,CHN",
    )
    assert len(dedup["rows"]) == 1
    assert dedup["rows"][0]["ranks"] == {"CHN": 1, "USA": 2}

    # HTTP Query max_length bounds reject oversized query parameters with 422
    test_app = FastAPI()
    test_app.include_router(data_routes.router)
    client = TestClient(test_app)
    assert (
        client.get("/api/indicators/industry-distribution", params={"metric": "year", "years": "2020"}).status_code
        == 422
    )
    assert (
        client.get("/api/indicators/industry-distribution", params={"metric": "x" * 81, "years": "2020"}).status_code
        == 422
    )
    assert (
        client.get(
            "/api/indicators/industry-distribution",
            params={"metric": "weighted degree", "years": "2020," * 30},
        ).status_code
        == 422
    )
    assert (
        client.get(
            "/api/indicators/industry-distribution",
            params={"metric": "weighted degree", "years": "2020", "industry": "C" * 41},
        ).status_code
        == 422
    )
    assert (
        client.get(
            "/api/indicators/industry-distribution",
            params={"metric": "weighted degree", "years": "2020", "countries": "CHN," * 25},
        ).status_code
        == 422
    )


def test_report_reference_excludes_year_and_propagates_concurrent_read_errors(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "PROCESSED_DIR", tmp_path)
    artifacts.clear_artifact_caches()

    # Missing artifacts return None / [] cleanly
    assert country_reference("PLv_GVC", 2020) is None
    assert industry_reference("weighted degree", 2020) == []

    # Country CSV with explicit year column: "year" and "country" are excluded
    pd.DataFrame(
        [(2020, "CHN", 3.5), (2020, "USA", 3.1), (2020, "DEU", 3.3)],
        columns=["year", "country", "PLv_GVC"],
    ).to_csv(tmp_path / "indicators_country_2020.csv", index=False)
    assert country_reference("PLv_GVC", 2020) is not None
    assert country_reference("year", 2020) is None
    assert country_reference("country", 2020) is None
    assert country_reference("PLv_GVC", 2020, share_of=("year", "PLv_GVC")) is None

    # Empty / corrupted artifact fails closed with ArtifactContractError instead of returning None / []
    (tmp_path / "indicators_country_2019.csv").write_text("", encoding="utf-8")
    (tmp_path / "indicators_industry_2019.csv").write_text("", encoding="utf-8")
    with pytest.raises(artifacts.ArtifactContractError):
        country_reference("PLv_GVC", 2019)
    with pytest.raises(artifacts.ArtifactContractError):
        industry_reference("weighted degree", 2019)

    # Concurrent file modification OSError from read_csv_artifact propagates fail-closed
    _industry_csv(tmp_path, year=2020)

    def raise_concurrent_write(_path):
        raise OSError("cache source changed during content hashing")

    monkeypatch.setattr("gvcsim.report_reference.read_csv_artifact", raise_concurrent_write)
    with pytest.raises(OSError, match="changed"):
        country_reference("PLv_GVC", 2020)
    with pytest.raises(OSError, match="changed"):
        industry_reference("weighted degree", 2020)
