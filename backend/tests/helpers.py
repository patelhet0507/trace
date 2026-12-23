import uuid
from typing import Any


def register(
    client,
    *,
    email: str | None = None,
    password: str = "correct-horse-battery-staple",
    display_name: str = "Test User",
) -> tuple[str, dict[str, Any]]:
    email = email or f"user-{uuid.uuid4().hex[:12]}@example.com"
    response = client.post(
        "/api/v1/auth/register",
        json={"email": email, "password": password, "display_name": display_name},
    )
    assert response.status_code == 201, response.text
    body = response.json()
    return body["access_token"], body["user"]


def auth_headers(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def click_action(sequence: int = 1, action_id: str | None = None) -> dict[str, Any]:
    return {
        "id": action_id or f"act_click_{sequence:04d}",
        "sequence": sequence,
        "timestamp": "2026-01-01T12:00:00.000Z",
        "type": "click",
        "url": "https://example.com/login",
        "pageTitle": "Login",
        "origin": "https://example.com",
        "element": {
            "tag": "button",
            "role": "button",
            "accessibleName": "Sign in",
            "visibleText": "Sign in",
            "attributes": {},
        },
        "locators": [
            {
                "strategy": "role_name",
                "role": "button",
                "accessibleName": "Sign in",
                "score": 90,
                "uniqueAtCapture": True,
            }
        ],
        "clickPoint": {"x": 12, "y": 24},
        "viewport": {"width": 1280, "height": 720},
    }


def input_action(
    sequence: int = 2,
    *,
    sensitive: bool = False,
    value: str | None = None,
    approved: bool = False,
) -> dict[str, Any]:
    action: dict[str, Any] = {
        "id": f"act_input_{sequence:04d}",
        "sequence": sequence,
        "timestamp": "2026-01-01T12:00:01.000Z",
        "type": "input",
        "inputType": "email",
        "url": "https://example.com/login",
        "pageTitle": "Login",
        "origin": "https://example.com",
        "element": {
            "tag": "input",
            "name": "email",
            "role": "textbox",
            "accessibleName": "Email",
            "attributes": {"type": "email"},
        },
        "locators": [
            {
                "strategy": "attribute",
                "selector": 'input[name="email"]',
                "score": 80,
                "uniqueAtCapture": True,
            }
        ],
        "viewport": {"width": 1280, "height": 720},
        "sensitive": sensitive,
        "valueIncluded": value is not None,
        "userApproved": approved,
        "redacted": value is None,
    }
    if value is not None:
        action["value"] = value
    return action


def create_workflow(
    client,
    headers: dict[str, str],
    *,
    name: str = "Example workflow",
    actions: list[dict[str, Any]] | None = None,
    website_origin: str = "https://example.com",
) -> dict[str, Any]:
    response = client.post(
        "/api/v1/workflows",
        json={
            "name": name,
            "description": "A test workflow",
            "website_origin": website_origin,
            "actions": actions or [click_action()],
        },
        headers=headers,
    )
    assert response.status_code == 201, response.text
    return response.json()


def create_share(
    client,
    headers: dict[str, str],
    workflow_id: str,
    *,
    permission: str = "view",
    audience: str = "anyone",
    invited_emails: list[str] | None = None,
    expires_in_hours: int | None = None,
) -> dict[str, Any]:
    body: dict[str, Any] = {"permission": permission, "audience": audience}
    if invited_emails is not None:
        body["invited_emails"] = invited_emails
    if expires_in_hours is not None:
        body["expires_in_hours"] = expires_in_hours
    response = client.post(
        f"/api/v1/workflows/{workflow_id}/shares", json=body, headers=headers
    )
    assert response.status_code == 201, response.text
    return response.json()
