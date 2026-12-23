import uuid
from datetime import timedelta

from sqlalchemy import select

from app.core.config import get_settings
from app.core.security import hash_share_token
from app.core.time import utcnow
from app.main import app as fastapi_app
from app.models import AuditLog, WorkflowShare
from app.services.rate_limit import FixedWindowRateLimiter, get_share_limiter
from tests.helpers import (
    auth_headers,
    click_action,
    create_share,
    create_workflow,
    input_action,
    register,
)


def _share_row(db, share_id: str) -> WorkflowShare:
    db.expire_all()
    row = db.get(WorkflowShare, uuid.UUID(share_id))
    assert row is not None
    return row


def test_share_token_is_only_stored_as_hash(client, db):
    token, _ = register(client)
    headers = auth_headers(token)
    workflow = create_workflow(client, headers)

    created = create_share(client, headers, workflow["id"], permission="duplicate")
    plain_token = created["token"]
    assert created["share_url"] == f"http://localhost:5173/r/{plain_token}"
    assert len(plain_token) >= 32

    row = _share_row(db, created["share"]["id"])
    expected_hash = hash_share_token(plain_token, get_settings().share_token_pepper)
    assert row.token_hash == expected_hash
    assert plain_token not in row.token_hash
    assert row.expires_at is not None
    assert row.revoked_at is None

    listed = client.get(f"/api/v1/workflows/{workflow['id']}/shares", headers=headers)
    assert listed.status_code == 200
    assert plain_token not in listed.text


def test_public_preview_and_access_audit(client, db):
    token, _ = register(client)
    headers = auth_headers(token)
    workflow = create_workflow(client, headers)
    created = create_share(client, headers, workflow["id"])
    plain_token = created["token"]

    response = client.get(f"/api/v1/shares/{plain_token}")
    assert response.status_code == 200, response.text
    preview = response.json()["preview"]
    assert preview["workflow_name"] == "Example workflow"
    assert preview["website_origin"] == "https://example.com"
    assert preview["action_count"] == 1
    assert preview["action_summary"] == {"click": 1}
    assert preview["permission"] == "view"
    assert preview["shared_by_display_name"] == "Test User"

    row = _share_row(db, created["share"]["id"])
    assert row.access_count == 1
    assert row.last_accessed_at is not None
    assert db.scalar(select(AuditLog).where(AuditLog.action == "share.accessed")) is not None


def test_invalid_expired_and_revoked_links_look_identical(client, db):
    token, _ = register(client)
    headers = auth_headers(token)
    workflow = create_workflow(client, headers)

    unknown = client.get("/api/v1/shares/" + "x" * 43)

    expired_share = create_share(client, headers, workflow["id"])
    expired_row = _share_row(db, expired_share["share"]["id"])
    expired_row.expires_at = utcnow() - timedelta(hours=1)
    db.commit()
    expired = client.get(f"/api/v1/shares/{expired_share['token']}")

    revoked_share = create_share(client, headers, workflow["id"])
    client.delete(f"/api/v1/shares/{revoked_share['share']['id']}", headers=headers)
    revoked = client.get(f"/api/v1/shares/{revoked_share['token']}")

    for response in (unknown, expired, revoked):
        assert response.status_code == 404
    assert unknown.json() == expired.json() == revoked.json()
    assert unknown.json()["error"]["code"] == "share_unavailable"


def test_invited_share_requires_the_invited_account(client):
    owner_token, _ = register(client, email="owner@example.com")
    invited_token, invited_user = register(client, email="invited@example.com")
    other_token, _ = register(client, email="other@example.com")
    headers = auth_headers(owner_token)
    workflow = create_workflow(client, headers)
    created = create_share(
        client,
        headers,
        workflow["id"],
        audience="invited",
        invited_emails=[invited_user["email"]],
    )
    plain_token = created["token"]

    anonymous = client.get(f"/api/v1/shares/{plain_token}")
    assert anonymous.status_code == 401

    wrong_user = client.get(
        f"/api/v1/shares/{plain_token}", headers=auth_headers(other_token)
    )
    assert wrong_user.status_code == 404

    invited = client.get(
        f"/api/v1/shares/{plain_token}", headers=auth_headers(invited_token)
    )
    assert invited.status_code == 200


def test_duplicate_share_package_is_sanitized(client):
    token, _ = register(client)
    headers = auth_headers(token)
    workflow = create_workflow(
        client,
        headers,
        actions=[click_action(1), input_action(2)],
    )
    created = create_share(client, headers, workflow["id"], permission="duplicate")
    plain_token = created["token"]

    response = client.get(f"/api/v1/shares/{plain_token}/package")
    assert response.status_code == 200, response.text
    package = response.json()["package"]
    assert package["packageVersion"] == 1
    assert package["share"]["permission"] == "duplicate"
    assert package["workflow"]["sourceVersionId"] == workflow["latest_version_id"]
    assert len(package["workflow"]["actions"]) == 2
    for forbidden in ("cookies", "authorization", "password", "session"):
        assert forbidden not in str(package).lower()


def test_view_only_share_cannot_be_imported(client, db):
    token, _ = register(client)
    headers = auth_headers(token)
    workflow = create_workflow(client, headers)
    created = create_share(client, headers, workflow["id"], permission="view")

    response = client.get(f"/api/v1/shares/{created['token']}/package")
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "import_not_allowed"


def test_share_references_an_exact_version(client, db):
    token, _ = register(client)
    headers = auth_headers(token)
    workflow = create_workflow(client, headers)
    version_two = client.post(
        f"/api/v1/workflows/{workflow['id']}/versions",
        json={"actions": [click_action(1), input_action(2)]},
        headers=headers,
    ).json()
    version_one_id = next(
        version["id"] for version in version_two["versions"] if version["version_number"] == 1
    )

    response = client.post(
        f"/api/v1/workflows/{workflow['id']}/shares",
        json={"permission": "duplicate", "version_id": version_one_id},
        headers=headers,
    )
    assert response.status_code == 201
    plain_token = response.json()["token"]

    preview = client.get(f"/api/v1/shares/{plain_token}").json()["preview"]
    assert preview["action_count"] == 1

    package = client.get(f"/api/v1/shares/{plain_token}/package").json()["package"]
    assert package["workflow"]["sourceVersionId"] == version_one_id


def test_revoke_requires_ownership_and_is_idempotent(client):
    token_a, _ = register(client)
    token_b, _ = register(client)
    headers_a = auth_headers(token_a)
    headers_b = auth_headers(token_b)
    workflow = create_workflow(client, headers_a)
    created = create_share(client, headers_a, workflow["id"])
    share_id = created["share"]["id"]

    assert client.delete(f"/api/v1/shares/{share_id}", headers=headers_b).status_code == 404
    assert client.delete(f"/api/v1/shares/{share_id}", headers=headers_a).status_code == 204
    assert client.delete(f"/api/v1/shares/{share_id}", headers=headers_a).status_code == 204
    assert client.get(f"/api/v1/shares/{created['token']}").status_code == 404


def test_share_creation_requires_ownership(client):
    token_a, _ = register(client)
    token_b, _ = register(client)
    workflow = create_workflow(client, auth_headers(token_a))
    response = client.post(
        f"/api/v1/workflows/{workflow['id']}/shares",
        json={"permission": "view"},
        headers=auth_headers(token_b),
    )
    assert response.status_code == 404


def test_share_expiry_limits_and_audience_validation(client):
    token, _ = register(client)
    headers = auth_headers(token)
    workflow = create_workflow(client, headers)

    too_long = client.post(
        f"/api/v1/workflows/{workflow['id']}/shares",
        json={"expires_in_hours": 10_000},
        headers=headers,
    )
    assert too_long.status_code == 422
    assert too_long.json()["error"]["code"] == "invalid_expiry"

    invited_without_emails = client.post(
        f"/api/v1/workflows/{workflow['id']}/shares",
        json={"audience": "invited"},
        headers=headers,
    )
    assert invited_without_emails.status_code == 422

    emails_with_anyone = client.post(
        f"/api/v1/workflows/{workflow['id']}/shares",
        json={"audience": "anyone", "invited_emails": ["a@example.com"]},
        headers=headers,
    )
    assert emails_with_anyone.status_code == 422

    zero_hours = client.post(
        f"/api/v1/workflows/{workflow['id']}/shares",
        json={"expires_in_hours": 0},
        headers=headers,
    )
    assert zero_hours.status_code == 422


def test_share_resolution_is_rate_limited(client):
    token, _ = register(client)
    headers = auth_headers(token)
    workflow = create_workflow(client, headers)
    created = create_share(client, headers, workflow["id"])
    plain_token = created["token"]

    limiter = FixedWindowRateLimiter(2, window_seconds=60)
    fastapi_app.dependency_overrides[get_share_limiter] = lambda: limiter
    assert client.get(f"/api/v1/shares/{plain_token}").status_code == 200
    assert client.get(f"/api/v1/shares/{plain_token}").status_code == 200
    limited = client.get(f"/api/v1/shares/{plain_token}")
    assert limited.status_code == 429
    assert limited.json()["error"]["code"] == "rate_limited"


def test_share_inbox_and_authenticated_package(client):
    owner_token, _ = register(client, email="owner@example.com")
    recipient_token, recipient = register(client, email="recipient@example.com")
    other_token, _ = register(client, email="other@example.com")
    owner_headers = auth_headers(owner_token)
    recipient_headers = auth_headers(recipient_token)
    workflow = create_workflow(client, owner_headers)
    created = create_share(
        client,
        owner_headers,
        workflow["id"],
        audience="invited",
        invited_emails=[recipient["email"]],
        permission="duplicate",
    )
    share_id = created["share"]["id"]

    assert client.get("/api/v1/share-inbox").status_code == 401

    inbox = client.get("/api/v1/share-inbox", headers=recipient_headers)
    assert inbox.status_code == 200, inbox.text
    assert inbox.json()["total"] == 1
    assert inbox.json()["items"][0]["share_id"] == share_id
    assert inbox.json()["items"][0]["workflow_name"] == "Example workflow"

    package = client.get(
        f"/api/v1/share-inbox/{share_id}/package", headers=recipient_headers
    )
    assert package.status_code == 200, package.text
    assert package.json()["package"]["workflow"]["name"] == "Example workflow"

    not_invited = client.get(
        f"/api/v1/share-inbox/{share_id}/package", headers=auth_headers(other_token)
    )
    assert not_invited.status_code == 404

    client.delete(f"/api/v1/shares/{share_id}", headers=owner_headers)
    assert (
        client.get("/api/v1/share-inbox", headers=recipient_headers).json()["total"]
        == 0
    )


def test_view_only_inbox_share_cannot_be_packaged(client):
    owner_token, _ = register(client, email="owner@example.com")
    recipient_token, recipient = register(client, email="recipient@example.com")
    owner_headers = auth_headers(owner_token)
    workflow = create_workflow(client, owner_headers)
    created = create_share(
        client,
        owner_headers,
        workflow["id"],
        audience="invited",
        invited_emails=[recipient["email"]],
        permission="view",
    )
    response = client.get(
        f"/api/v1/share-inbox/{created['share']['id']}/package",
        headers=auth_headers(recipient_token),
    )
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "import_not_allowed"
