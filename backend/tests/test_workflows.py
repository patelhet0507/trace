import pytest

from tests.helpers import (
    auth_headers,
    click_action,
    create_workflow,
    input_action,
    register,
)


def test_create_and_fetch_workflow(client):
    token, _ = register(client)
    headers = auth_headers(token)
    workflow = create_workflow(client, headers)

    assert workflow["action_count"] == 1
    assert workflow["latest_version_number"] == 1
    assert workflow["website_origin"] == "https://example.com"
    assert workflow["latest_steps"][0]["action_type"] == "click"
    assert workflow["versions"][0]["action_count"] == 1

    fetched = client.get(f"/api/v1/workflows/{workflow['id']}", headers=headers)
    assert fetched.status_code == 200
    assert fetched.json()["name"] == "Example workflow"


def test_list_search_sort_and_favorite(client):
    token, _ = register(client)
    headers = auth_headers(token)
    alpha = create_workflow(client, headers, name="Alpha checkout")
    create_workflow(client, headers, name="Beta login")

    listed = client.get("/api/v1/workflows", headers=headers)
    assert listed.status_code == 200
    assert listed.json()["total"] == 2

    searched = client.get(
        "/api/v1/workflows", params={"search": "checkout"}, headers=headers
    )
    assert [item["id"] for item in searched.json()["items"]] == [alpha["id"]]

    sorted_by_name = client.get(
        "/api/v1/workflows", params={"sort": "name_asc"}, headers=headers
    )
    assert [item["name"] for item in sorted_by_name.json()["items"]] == [
        "Alpha checkout",
        "Beta login",
    ]

    patched = client.patch(
        f"/api/v1/workflows/{alpha['id']}", json={"is_favorite": True}, headers=headers
    )
    assert patched.status_code == 200
    assert patched.json()["is_favorite"] is True
    favorites = client.get(
        "/api/v1/workflows", params={"favorite": "true"}, headers=headers
    )
    assert favorites.json()["total"] == 1


def test_patch_and_delete_workflow(client):
    token, _ = register(client)
    headers = auth_headers(token)
    workflow = create_workflow(client, headers)

    patched = client.patch(
        f"/api/v1/workflows/{workflow['id']}",
        json={"name": "Renamed", "description": None},
        headers=headers,
    )
    assert patched.status_code == 200
    assert patched.json()["name"] == "Renamed"
    assert patched.json()["description"] is None

    deleted = client.delete(f"/api/v1/workflows/{workflow['id']}", headers=headers)
    assert deleted.status_code == 204
    assert client.get(f"/api/v1/workflows/{workflow['id']}", headers=headers).status_code == 404


def test_new_version_preserves_old_version(client):
    token, _ = register(client)
    headers = auth_headers(token)
    workflow = create_workflow(client, headers)

    response = client.post(
        f"/api/v1/workflows/{workflow['id']}/versions",
        json={"actions": [click_action(1), input_action(2)], "change_note": "added input"},
        headers=headers,
    )
    assert response.status_code == 201, response.text
    detail = response.json()
    assert detail["latest_version_number"] == 2
    assert detail["action_count"] == 2
    assert len(detail["versions"]) == 2
    assert len(detail["latest_steps"]) == 2
    first_version = next(v for v in detail["versions"] if v["version_number"] == 1)
    assert first_version["action_count"] == 1

    version_detail = client.get(
        f"/api/v1/workflows/{workflow['id']}/versions/{first_version['id']}",
        headers=headers,
    )
    assert version_detail.status_code == 200, version_detail.text
    assert version_detail.json()["version"]["version_number"] == 1
    assert len(version_detail.json()["steps"]) == 1

    other_token, _ = register(client)
    forbidden = client.get(
        f"/api/v1/workflows/{workflow['id']}/versions/{first_version['id']}",
        headers=auth_headers(other_token),
    )
    assert forbidden.status_code == 404


def test_ownership_isolation(client):
    token_a, _ = register(client)
    token_b, _ = register(client)
    workflow = create_workflow(client, auth_headers(token_a))
    headers_b = auth_headers(token_b)

    for method, url, body in [
        ("get", f"/api/v1/workflows/{workflow['id']}", None),
        ("patch", f"/api/v1/workflows/{workflow['id']}", {"name": "stolen"}),
        ("delete", f"/api/v1/workflows/{workflow['id']}", None),
        (
            "post",
            f"/api/v1/workflows/{workflow['id']}/versions",
            {"actions": [click_action()]},
        ),
    ]:
        kwargs = {"headers": headers_b}
        if body is not None:
            kwargs["json"] = body
        response = getattr(client, method)(url, **kwargs)
        assert response.status_code == 404, (method, url, response.text)


def test_anonymous_access_is_rejected(client):
    assert client.get("/api/v1/workflows").status_code == 401
    assert client.post("/api/v1/workflows", json={}).status_code == 401


@pytest.mark.parametrize(
    ("actions", "origin"),
    [
        ([{**click_action(), "type": "eval_js"}], "https://example.com"),
        ([{**click_action(), "url": "javascript:alert(1)"}], "https://example.com"),
        ([{**click_action(), "origin": "https://evil.example"}], "https://example.com"),
        ([input_action(sensitive=True, value="hunter2", approved=True)], "https://example.com"),
        ([input_action(value="alice@example.com", approved=False)], "https://example.com"),
        ([click_action(1, "same_id_0001"), click_action(2, "same_id_0001")], "https://example.com"),
        ([click_action(5), click_action(3)], "https://example.com"),
        ([click_action()], "https://example.com/path"),
        ([click_action()], "javascript:alert(1)"),
    ],
)
def test_invalid_workflows_are_rejected(client, actions, origin):
    token, _ = register(client)
    response = client.post(
        "/api/v1/workflows",
        json={
            "name": "Invalid",
            "website_origin": origin,
            "actions": actions,
        },
        headers=auth_headers(token),
    )
    assert response.status_code == 422, response.text
    assert response.json()["error"]["code"] in {
        "invalid_actions",
        "invalid_website_origin",
    }


def test_approved_ordinary_input_value_is_allowed(client):
    token, _ = register(client)
    workflow = create_workflow(
        client,
        auth_headers(token),
        actions=[input_action(value="alice@example.com", approved=True)],
    )
    step = workflow["latest_steps"][0]
    assert step["action"]["value"] == "alice@example.com"
    assert step["action"]["userApproved"] is True
