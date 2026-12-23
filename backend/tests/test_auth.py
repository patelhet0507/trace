from tests.helpers import auth_headers, register


def test_register_login_and_me(client):
    token, user = register(client, email="alice@example.com", display_name="Alice")
    assert user["email"] == "alice@example.com"

    me = client.get("/api/v1/auth/me", headers=auth_headers(token))
    assert me.status_code == 200
    assert me.json()["display_name"] == "Alice"

    login = client.post(
        "/api/v1/auth/login",
        json={"email": "alice@example.com", "password": "correct-horse-battery-staple"},
    )
    assert login.status_code == 200
    assert login.json()["access_token"]


def test_duplicate_email_is_rejected(client):
    register(client, email="dup@example.com")
    response = client.post(
        "/api/v1/auth/register",
        json={
            "email": "DUP@example.com",
            "password": "another-long-password",
            "display_name": "Dup",
        },
    )
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "email_in_use"


def test_login_with_wrong_password_fails(client):
    register(client, email="alice@example.com")
    response = client.post(
        "/api/v1/auth/login",
        json={"email": "alice@example.com", "password": "wrong-password"},
    )
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "invalid_credentials"


def test_login_for_unknown_email_fails_identically(client):
    response = client.post(
        "/api/v1/auth/login",
        json={"email": "nobody@example.com", "password": "whatever-long"},
    )
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "invalid_credentials"


def test_me_requires_auth(client):
    assert client.get("/api/v1/auth/me").status_code == 401


def test_tampered_jwt_is_rejected(client):
    token, _ = register(client)
    tampered = token[:-3] + ("abc" if not token.endswith("abc") else "xyz")
    response = client.get("/api/v1/auth/me", headers=auth_headers(tampered))
    assert response.status_code == 401
    assert response.json()["error"]["code"] == "invalid_token"


def test_password_is_never_returned(client):
    token, _ = register(client)
    me = client.get("/api/v1/auth/me", headers=auth_headers(token))
    assert "password" not in me.text.lower()


def test_profile_update_and_password_change(client):
    token, _ = register(
        client, email="settings@example.com", password="old-password-123"
    )
    headers = auth_headers(token)

    updated = client.patch(
        "/api/v1/auth/me", json={"display_name": "New Name"}, headers=headers
    )
    assert updated.status_code == 200
    assert updated.json()["display_name"] == "New Name"
    assert client.get("/api/v1/auth/me", headers=headers).json()["display_name"] == "New Name"

    rejected = client.post(
        "/api/v1/auth/change-password",
        json={"current_password": "wrong-password", "new_password": "new-password-123"},
        headers=headers,
    )
    assert rejected.status_code == 401
    assert rejected.json()["error"]["code"] == "invalid_password"

    changed = client.post(
        "/api/v1/auth/change-password",
        json={"current_password": "old-password-123", "new_password": "new-password-123"},
        headers=headers,
    )
    assert changed.status_code == 204

    assert (
        client.post(
            "/api/v1/auth/login",
            json={"email": "settings@example.com", "password": "old-password-123"},
        ).status_code
        == 401
    )
    assert (
        client.post(
            "/api/v1/auth/login",
            json={"email": "settings@example.com", "password": "new-password-123"},
        ).status_code
        == 200
    )

    unchanged = client.post(
        "/api/v1/auth/change-password",
        json={"current_password": "new-password-123", "new_password": "new-password-123"},
        headers=headers,
    )
    assert unchanged.status_code == 422
    assert unchanged.json()["error"]["code"] == "password_unchanged"
