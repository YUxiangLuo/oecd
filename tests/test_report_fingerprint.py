import copy
import subprocess
import sys

import pytest

from gvcsim.classroom import records
from gvcsim.regression.spec import ModelSpec
from gvcsim.regression.teaching import default_baseline


def _session():
    return {
        "version": "experiment-session-simple-v4",
        "steps": {
            "1": {"data": {"slice": {"year": 2020}, "observation": {"row": "CHN_A01_02", "value": 1.0}}},
            "2": {"data": {"year": 2020, "country": "CHN", "compared": ["CHN", "USA"], "observations": [{"value": 1}]}},
            "9": {"data": {"chart": "heat", "drill": "CHN", "heat_sort": "degree", "observations": [{"value": 2}]}},
        },
        "shared": {},
    }


def _report_for(session):
    return {
        "provenance": {
            "session_fingerprint": records._session_fingerprint(session),
            "report_inputs_fingerprint": records.report_fingerprint(session),
        }
    }


def test_browsing_view_settings_does_not_outdate_a_report_but_changing_material_does():
    session = _session()
    report = _report_for(session)
    browsed = copy.deepcopy(session)
    browsed["steps"]["1"]["data"]["slice"] = {"year": 2016}
    browsed["steps"]["2"]["data"].update(year=2017, country="KOR")
    browsed["steps"]["9"]["data"].update(chart="network", drill="USA", heat_sort="betweenness", heat_coverage="all")
    assert records.report_matches_session(browsed, report)

    changed = copy.deepcopy(session)
    changed["steps"]["2"]["data"]["compared"] = ["KOR", "USA"]
    assert not records.report_matches_session(changed, report)


def test_exploration_view_selections_do_not_outdate_a_report():
    """Steps 6–9 keep the countries and view of an exploration-only chart; that is browsing, not material."""
    session = _session()
    report = _report_for(session)
    browsed = copy.deepcopy(session)
    browsed["steps"]["9"]["data"]["network_browse"] = {"countries": ["BRN", "USA"], "view": "topology"}
    browsed["steps"]["2"]["data"]["browse_selection"] = {"first": "BRN", "others": ["USA"], "view": "structure"}
    # The sentence a step records its material as is wording, not evidence: it never outdates a report.
    browsed["steps"]["2"]["data"]["material_label"] = "2020 年 外国增加值项占比：CHN 中国 11.730%"
    assert records.report_matches_session(browsed, report)


@pytest.mark.parametrize(
    "original,replacement,equivalent",
    [
        (2020, 2020.0, True),
        (0, -0.0, True),
        (123456789012345680000, 1.2345678901234568e20, True),
        (123456789012345683968, 1.2345678901234568e20, False),
        (1, True, False),
        (1, "1", False),
        (1, 1.0000000000000002, False),
    ],
)
def test_report_currency_uses_json_numeric_values_not_number_spelling(original, replacement, equivalent):
    session = _session()
    session["steps"]["2"]["data"]["observations"][0]["value"] = original
    report = _report_for(session)
    session["steps"]["2"]["data"]["observations"][0]["value"] = replacement
    assert records.report_matches_session(session, report) is equivalent


def test_answering_a_quiz_again_does_not_outdate_a_report():
    """A teacher's quiz edit makes students answer again; the report keeps the answers it was generated with."""
    session = _session()
    session["steps"]["1"]["data"]["quiz"] = {"answers": {"s01-z-cell": "a"}, "version": "course-quiz-v8"}
    report = _report_for(session)
    answered_again = copy.deepcopy(session)
    answered_again["steps"]["1"]["data"]["quiz"] = {"answers": {"s01-z-cell-r1": "b"}, "version": "quiz-step-1-r1"}
    assert records.report_matches_session(answered_again, report)
    del answered_again["steps"]["1"]["data"]["quiz"]
    assert records.report_matches_session(answered_again, report)


def test_records_saved_by_viewing_pages_are_not_student_work():
    viewed = {
        "steps": {
            "1": {
                "data": {
                    "slice": {"year": 2020},
                    "observation": {"row": "CHN_C27", "auto": True},
                    "material_label": "x",
                }
            },
            "2": {
                "data": {
                    "year": 2020,
                    "country": "CHN",
                    "compared": ["CHN"],
                    "observations": [{"value": 1, "source": "auto-indicator-comparison"}],
                    "material_label": "x",
                }
            },
            "9": {"data": {"network_browse": {"view": "global-network"}}},
            "10": {"data": {"compared": ["CAN", "AUS"], "teaching_industry": "C29", "teaching_example_chosen": False}},
        }
    }
    assert not records.has_student_work(viewed)
    assert not records.has_student_work({"steps": {}})

    for step, data in [
        ("1", {"observation": {"row": "CHN_C27"}}),
        ("2", {"quiz": {"answers": {"s02-fva": "a"}}}),
        ("6", {"observations": [{"value": 1}], "material_chosen": True}),
        ("10", {"compared": ["MEX"], "teaching_example_chosen": True}),
        ("11", {"run": {"outcome": "trade"}}),
        ("15", {"research_question": "为什么？"}),
    ]:
        worked = copy.deepcopy(viewed)
        worked["steps"].setdefault(step, {"data": {}})["data"].update(data)
        assert records.has_student_work(worked), (step, data)


def test_records_and_management_import_cleanly_in_fresh_subprocess():
    result = subprocess.run(
        [
            sys.executable,
            "-c",
            "import gvcsim.classroom.records as r; import gvcsim.classroom.management as m; "
            "from gvcsim.classroom import db; "
            "assert db.ReportChanged is r.ReportChanged and db.list_students is m.list_students",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr


@pytest.mark.parametrize(
    ("step", "outcome", "other_baseline"),
    [
        ("11", "trade", "DVAex_share"),
        ("12", "production", "3_VA_GVC_share"),
        ("13", "length", "PLy_GVC"),
        ("14", "network", "betweenesscentrality"),
    ],
)
def test_explicit_default_baseline_matches_omitted_baseline_in_report_fingerprint(step, outcome, other_baseline):
    spec = ModelSpec((0,), (), ("country_industry", "year")).canonical().to_dict()
    base_exp = {"spec": spec, "saved_at": "2026-10-11T09:00:00Z", "snapshot": {"result": {"coefs": []}}}

    omitted = _session()
    omitted["steps"][step] = {"data": {"experiment": copy.deepcopy(base_exp)}}
    explicit_default = _session()
    explicit_default["steps"][step] = {
        "data": {"experiment": {**copy.deepcopy(base_exp), "baseline": default_baseline(outcome).key}}
    }
    explicit_none = _session()
    explicit_none["steps"][step] = {"data": {"experiment": {**copy.deepcopy(base_exp), "baseline": None}}}
    non_default = _session()
    non_default["steps"][step] = {"data": {"experiment": {**copy.deepcopy(base_exp), "baseline": other_baseline}}}

    fp_omitted = records.report_fingerprint(omitted)
    assert records.report_fingerprint(explicit_default) == fp_omitted
    assert records.report_fingerprint(explicit_none) == fp_omitted
    assert records.report_matches_session(explicit_default, _report_for(omitted))
    assert records.report_fingerprint(non_default) != fp_omitted
