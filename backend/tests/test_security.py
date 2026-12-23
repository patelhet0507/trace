import uuid

import pytest
from sqlalchemy import select

from app.models import AuditLog, WorkflowShare, WorkflowVersion
from tests.helpers import (
    auth_headers,
    click_action,
    create_share,
    create_workflow,
    input_action,
    register,
)


def test_version_rows_are_immutable(client, db):
    token, _ = register(client)
    headers = auth_headers(token)
    workflow = create_workflow(client, headers)

    version = db.scalar(
        select(WorkflowVersion).where(
            WorkflowVersion.id == uuid.UUID(workflow["latest_version_id"])
        )
    )
    assert version is not None
    version.change_note = "tampered"
    with pytest.raises(RuntimeError, match="immutable"):
        db.commit()
    db.rollback()


def test_error_details_never_echo_sensitive_values(client):
    token, _ = register(client)
    secret = "hunter2-super-secret"
    response = client.post(
        "/api/v1/workflows",
        json={
            "name": "Bad",
            "website_origin": "https://example.com",
            "actions": [input_action(sensitive=True, value=secret, approved=True)],
        },
        headers=auth_headers(token),
    )
    assert response.status_code == 422
    assert secret not in response.text


def test_audit_logs_never_contain_share_tokens_or_passwords(client, db):
    password = "correct-horse-battery-staple"
    token, _ = register(client, password=password)
    headers = auth_headers(token)
    workflow = create_workflow(client, headers)
    created = create_share(client, headers, workflow["id"], permission="duplicate")
    client.get(f"/api/v1/shares/{created['token']}")
    client.get(f"/api/v1/shares/{created['token']}/package")

    logs = db.scalars(select(AuditLog)).all()
    assert logs
    serialized = " ".join(str(log.metadata_json) for log in logs)
    assert created["token"] not in serialized
    assert password not in serialized


def test_share_preview_never_exposes_token_hash(client, db):
    token, _ = register(client)
    headers = auth_headers(token)
    workflow = create_workflow(client, headers)
    created = create_share(client, headers, workflow["id"], permission="duplicate")

    db.expire_all()
    row = db.get(WorkflowShare, uuid.UUID(created["share"]["id"]))
    preview = client.get(f"/api/v1/shares/{created['token']}")
    assert preview.status_code == 200
    assert row.token_hash not in preview.text


def test_unknown_routes_use_the_error_envelope(client):
    response = client.get("/api/v1/does-not-exist")
    assert response.status_code == 404
    assert set(response.json()["error"]) >= {"code", "message"}


def test_website_origin_is_normalized(client):
    token, _ = register(client)
    workflow = create_workflow(
        client,
        auth_headers(token),
        website_origin="https://example.com/",
    )
    assert workflow["website_origin"] == "https://example.com"


def test_actions_with_script_urls_are_rejected(client):
    token, _ = register(client)
    response = client.post(
        "/api/v1/workflows",
        json={
            "name": "Bad URL",
            "website_origin": "https://example.com",
            "actions": [{**click_action(), "url": "javascript:alert(1)"}],
        },
        headers=auth_headers(token),
    )
    assert response.status_code == 422
