import os
import subprocess
import sys

import pytest

from gvcsim import config
from gvcsim.config import ROOT


@pytest.mark.parametrize("configured,expected", [(None, 2592000), ("28800", 28800)])
def test_teaching_login_default_and_explicit_override(configured, expected):
    environment = os.environ.copy()
    environment.pop("GVCSIM_TOKEN_TTL_SECONDS", None)
    if configured is not None:
        environment["GVCSIM_TOKEN_TTL_SECONDS"] = configured
    actual = subprocess.check_output(
        [sys.executable, "-c", "from gvcsim.config import TOKEN_TTL_SECONDS; print(TOKEN_TTL_SECONDS)"],
        env=environment,
        text=True,
    )
    assert int(actual) == expected


def test_service_uses_one_worker_and_small_fixed_limits():
    service = (ROOT / "deploy" / "gvcsim-api.service").read_text()
    assert "--workers" not in service
    assert "--limit-concurrency 512" in service
    assert "ExecStartPre=/opt/gvcsim/current/.venv/bin/gvcsim preflight" in service
    assert "RuntimeDirectory=" not in service
    assert "ReadOnlyPaths=/opt/gvcsim/shared/data /opt/gvcsim/shared/OECD_ICIO" in service
    assert "ReadWritePaths=/opt/gvcsim/shared/run" not in service
    assert "shared/reports" not in service


def test_environment_has_bounded_request_rates_without_removed_evidence_or_pool_tuning():
    environment = (ROOT / "deploy" / "gvcsim.env.example").read_text()
    for removed in ("EVIDENCE_SECRET", "LOGIN_MAX", "CPU_QUEUE", "CPU_CONCURRENCY", "DB_POOL"):
        assert removed not in environment
    assert "GVCSIM_TOKEN_TTL_SECONDS=2592000" in environment
    assert "GVCSIM_LOGIN_ATTEMPTS_PER_MINUTE=10" in environment
    assert "GVCSIM_LOGIN_SOURCE_ATTEMPTS_PER_MINUTE=120" in environment
    assert "GVCSIM_REGRESSION_RUNS_PER_MINUTE=20" in environment
    assert "GVCSIM_DATA_DIR=/opt/gvcsim/shared/data" in environment
    assert "GVCSIM_RAW_DATA_DIR=/opt/gvcsim/shared/OECD_ICIO" in environment
    assert "GVCSIM_PUBLICATION_LOCK_DIR" not in environment
    local_ci = (ROOT / "scripts" / "local_ci.sh").read_text()
    assert "GVCSIM_EVIDENCE_SECRET" not in local_ci
    assert "learning_evidence_events" not in local_ci


def test_shipped_production_placeholders_are_rejected_case_insensitively(monkeypatch):
    environment = {
        key: value
        for line in (ROOT / "deploy" / "gvcsim.env.example").read_text().splitlines()
        if line and not line.startswith("#") and "=" in line
        for key, value in [line.split("=", 1)]
    }
    monkeypatch.setattr(config, "IS_PRODUCTION", True)
    monkeypatch.setattr(config, "DEMO_MODE", False)
    monkeypatch.setattr(config, "_data_dir_setting", environment["GVCSIM_DATA_DIR"])
    monkeypatch.setattr(config, "_raw_data_dir_setting", environment["GVCSIM_RAW_DATA_DIR"])

    monkeypatch.setattr(config, "PG_DSN", environment["GVCSIM_PG_DSN"].swapcase())
    monkeypatch.setattr(config, "AUTH_SECRET", "x" * 32)
    with pytest.raises(config.ConfigurationError, match="GVCSIM_PG_DSN") as dsn_error:
        config.validate_security_config()
    assert "change_me" not in str(dsn_error.value).casefold()

    monkeypatch.setattr(config, "PG_DSN", "postgresql://gvcsim:secret@127.0.0.1:5432/gvclab")
    monkeypatch.setattr(config, "AUTH_SECRET", environment["GVCSIM_AUTH_SECRET"].swapcase())
    with pytest.raises(config.ConfigurationError, match="GVCSIM_AUTH_SECRET") as secret_error:
        config.validate_security_config()
    assert "change_me" not in str(secret_error.value).casefold()


def test_production_requires_explicit_shared_data_paths(monkeypatch):
    monkeypatch.setattr(config, "IS_PRODUCTION", True)
    monkeypatch.setattr(config, "DEMO_MODE", False)
    monkeypatch.setattr(config, "AUTH_SECRET", "x" * 32)
    monkeypatch.setattr(config, "_data_dir_setting", "")
    monkeypatch.setattr(config, "_raw_data_dir_setting", "")

    with pytest.raises(config.ConfigurationError, match="GVCSIM_DATA_DIR"):
        config.validate_security_config()

    monkeypatch.setattr(config, "_data_dir_setting", "data")
    monkeypatch.setattr(config, "_raw_data_dir_setting", "/srv/gvcsim/raw")
    with pytest.raises(config.ConfigurationError, match="绝对路径"):
        config.validate_security_config()


def test_nginx_keeps_transport_limits_while_application_owns_identity_rates():
    nginx = (ROOT / "deploy" / "nginx-gvcsim.conf").read_text()
    assert "limit_req" not in nginx
    assert "proxy_read_timeout 120s" in nginx
    assert "keepalive 8;" in nginx and "keepalive_timeout 2s;" in nginx
    assert "gzip on;" in nginx
    assert "gzip_vary on;" in nginx
    assert "application/javascript" in nginx and "application/json" in nginx


@pytest.mark.parametrize(
    ("attribute", "setting"),
    [
        ("THREAD_TOKENS", "GVCSIM_THREAD_TOKENS"),
        ("LOGIN_ATTEMPTS_PER_MINUTE", "GVCSIM_LOGIN_ATTEMPTS_PER_MINUTE"),
        ("LOGIN_SOURCE_ATTEMPTS_PER_MINUTE", "GVCSIM_LOGIN_SOURCE_ATTEMPTS_PER_MINUTE"),
        ("REGRESSION_RUNS_PER_MINUTE", "GVCSIM_REGRESSION_RUNS_PER_MINUTE"),
    ],
)
def test_capacity_configuration_rejects_nonpositive_request_limits(monkeypatch, attribute, setting):
    monkeypatch.setattr(config, attribute, 0)
    with pytest.raises(config.ConfigurationError, match=setting):
        config.validate_capacity_config()


def test_nginx_lets_course_readings_embed_and_revalidates_index():
    nginx = (ROOT / "deploy" / "nginx-gvcsim.conf").read_text()
    assert "include proxy_params" not in nginx
    assert "listen 443 ssl;" in nginx and "listen [::]:443 ssl;" in nginx and "http2 on;" in nginx
    for location in ("location /api/ {", "location = /health {", "location = /health/live {"):
        block = nginx.split(location, 1)[1].split("}", 1)[0]
        assert block.count("proxy_set_header Host $http_host;") == 1
        assert block.count("proxy_set_header X-Real-IP $remote_addr;") == 1
        assert block.count("proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;") == 1
        assert block.count("proxy_set_header X-Forwarded-Proto https;") == 1

    assets = nginx.split("location ^~ /assets/ {", 1)[1].split("}", 1)[0]
    assert 'add_header Cache-Control "public, immutable";' in assets
    assert 'add_header Cache-Control "public, immutable" always;' not in assets
    assert "Strict-Transport-Security" in assets and "frame-ancestors 'none'" in assets

    readings = nginx.split("location ^~ /readings/ {", 1)[1].split("}", 1)[0]
    # The reading library previews PDFs with <object>; frame-ancestors 'none' would blank them,
    # while all other CSP directives must still match the server-level policy.
    expected_readings_csp = (
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        "img-src 'self' data:; connect-src 'self'; font-src 'self'; "
        "frame-ancestors 'self'; base-uri 'self'; form-action 'self'"
    )
    assert f'add_header Content-Security-Policy "{expected_readings_csp}" always;' in readings

    spa = nginx.split("location / {", 1)[1].split("}", 1)[0]
    assert 'add_header Cache-Control "no-cache" always;' in spa
    # A location-level add_header drops server-level headers, so the page CSP must be repeated.
    assert "frame-ancestors 'none'" in spa and "Strict-Transport-Security" in spa
