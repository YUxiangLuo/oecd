import json

import pytest

from gvcsim import release_verification as verification


@pytest.fixture
def verification_tree(tmp_path, monkeypatch):
    for name in (
        ".python-version",
        "deploy/gvcsim-api.service",
        "deploy/nginx-gvcsim.conf",
        "gvcsim/example.py",
        "frontend/src/main.tsx",
        "frontend/package.json",
        "frontend/bun.lock",
        "frontend/vite.config.ts",
        "frontend/index.html",
        "frontend/tsconfig.json",
        "frontend/public/favicon.svg",
        "frontend/public/readings/guide.pdf",
        "实验手册.pdf",
        "uv.lock",
        "pyproject.toml",
        "processed/panel_teaching.csv",
    ):
        path = tmp_path / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("test source\n")
    root = tmp_path / "processed"
    metadata = {"release_id": "a" * 32, "artifact_contract_version": 17, "years": [2020]}
    (root / "dataset.json").write_text(json.dumps(metadata))
    monkeypatch.setattr(verification.config, "ROOT", tmp_path)
    monkeypatch.setattr(verification.config, "PROCESSED_DIR", root)
    monkeypatch.setattr(
        verification.artifacts, "dataset_metadata", lambda p: json.loads((p / "dataset.json").read_text())
    )
    monkeypatch.setattr(verification, "_validate_inputs", lambda _: {})
    evidence = {
        "format": verification.FORMAT,
        "passed": True,
        "provenance": verification.provenance(root),
        "summary": {"models": 136},
    }
    path = tmp_path / "evidence.json"
    path.write_text(json.dumps(evidence))
    return tmp_path, path


@pytest.mark.parametrize(
    "changed",
    [
        ".python-version",
        "deploy/gvcsim-api.service",
        "deploy/nginx-gvcsim.conf",
        "gvcsim/example.py",
        "frontend/src/main.tsx",
        "frontend/index.html",
        "frontend/tsconfig.json",
        "frontend/public/favicon.svg",
        "frontend/public/readings/guide.pdf",
        "实验手册.pdf",
        "uv.lock",
        "processed/panel_teaching.csv",
        "processed/dataset.json",
    ],
)
def test_evidence_rejects_changed_data_code_assets_and_build_inputs(verification_tree, changed):
    root, path = verification_tree
    prov = verification.provenance(root / "processed")
    for pkg in ("fastapi", "pydantic", "uvicorn", "anyio", "psycopg"):
        assert pkg in prov["packages"] and prov["packages"][pkg]
    assert verification.check_evidence(path) == {"models": 136}
    if changed.endswith("dataset.json"):
        value = json.loads((root / changed).read_text())
        value["release_id"] = "b" * 32
        (root / changed).write_text(json.dumps(value))
    else:
        (root / changed).write_text("changed content\n")
    with pytest.raises(ValueError, match="不匹配"):
        verification.check_evidence(path)


def test_failed_or_unversioned_evidence_is_not_a_deployment_gate(verification_tree):
    _, path = verification_tree
    value = json.loads(path.read_text())
    for replacement in ({"passed": False}, {"format": "old"}):
        path.write_text(json.dumps({**value, **replacement}))
        with pytest.raises(ValueError, match="格式不匹配或未通过"):
            verification.check_evidence(path)


def test_verify_gates_model_status_blocking_qc_policy_and_records_git_dirty(verification_tree, monkeypatch):
    from types import SimpleNamespace

    root, _ = verification_tree
    processed = root / "processed"
    monkeypatch.setattr(verification.artifacts, "read_csv_artifact", lambda _p: "stub-panel")
    monkeypatch.setattr(verification, "OUTCOMES", ["trade"])
    monkeypatch.setattr(verification, "selectable_baselines", lambda _o: [SimpleNamespace(key="FVA_share")])
    monkeypatch.setattr(verification, "PRESETS", [])

    model_state = {"status": "ok", "benchmark_passed": True}

    def fake_run(_panel, _design):
        res = SimpleNamespace(to_dict=lambda: {"status": model_state["status"], "cumulative": {"coef": -0.5}})
        return res, {"benchmark_passed": model_state["benchmark_passed"]}

    monkeypatch.setattr(verification, "run_design_with_benchmark", fake_run)

    output_checks = [
        {"name": "row_keys_and_coverage", "kind": "structure", "passed": True},
        {"name": "trade_identities", "kind": "mathematical", "passed": True},
        {"name": "panel_share_economic_domains", "kind": "economic", "passed": False},
    ]
    reg_input_checks = [
        {"name": "panel_keys_years_clusters", "kind": "structure", "passed": True},
        {"name": "treatment_timeline_preperiod", "kind": "design", "passed": False},
    ]
    monkeypatch.setattr(verification, "recompute_output_checks", lambda *_a, **_k: list(output_checks))
    monkeypatch.setattr(verification, "recompute_regression_input_checks", lambda *_a, **_k: list(reg_input_checks))

    git_state = {"commit": "abc1234\n", "porcelain": ""}

    def fake_subprocess_run(cmd, **_kwargs):
        if cmd[:2] == ["git", "rev-parse"]:
            return SimpleNamespace(returncode=0, stdout=git_state["commit"])
        if cmd[:2] == ["git", "status"]:
            return SimpleNamespace(returncode=0, stdout=git_state["porcelain"])
        raise AssertionError(f"unexpected command: {cmd}")

    monkeypatch.setattr(verification.subprocess, "run", fake_subprocess_run)

    # Non-blocking disclosure failures (economic / design) still pass, matching pipeline/publication policy
    report = verification.verify()
    assert report["passed"] is True
    assert report["git_commit_at_run"] == "abc1234"
    assert report["git_dirty_at_run"] is False
    assert report["summary"]["qc_checks"] == 5
    assert report["summary"]["qc_passed"] == 3
    assert report["summary"]["qc_blocking_checks"] == 3
    assert report["summary"]["qc_blocking_passed"] == 3
    assert report["summary"]["models_valid"] == 1

    # Dirty git tree is recorded accurately
    git_state["porcelain"] = " M gvcsim/example.py\n"
    dirty_report = verification.verify()
    assert dirty_report["git_dirty_at_run"] is True

    # Invalid model status fails verification even when benchmark_passed is True
    model_state["status"] = "invalid_design"
    bad_model = verification.verify()
    assert bad_model["passed"] is False
    assert bad_model["summary"]["models_valid"] == 0
    model_state["status"] = "ok"

    # Blocking mathematical QC failure fails verification
    output_checks[1] = {"name": "trade_identities", "kind": "mathematical", "passed": False}
    bad_qc = verification.verify()
    assert bad_qc["passed"] is False
    assert bad_qc["summary"]["qc_blocking_passed"] == 2
    assert processed.is_dir()
