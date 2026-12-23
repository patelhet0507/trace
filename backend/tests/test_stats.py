from tests.helpers import (
    auth_headers,
    click_action,
    create_share,
    create_workflow,
    register,
)


def test_overview_counts_are_real_and_user_scoped(client):
    token_a, _ = register(client, email="a@example.com")
    token_b, user_b = register(client, email="b@example.com")
    headers_a = auth_headers(token_a)

    first = create_workflow(client, headers_a, name="First")
    second = create_workflow(client, headers_a, name="Second")
    create_share(
        client,
        headers_a,
        first["id"],
        audience="invited",
        invited_emails=[user_b["email"]],
    )

    completed = client.post(
        "/api/v1/replays", json={"workflow_id": first["id"]}, headers=headers_a
    ).json()
    client.patch(
        f"/api/v1/replays/{completed['id']}",
        json={"status": "completed"},
        headers=headers_a,
    )
    failed = client.post(
        "/api/v1/replays", json={"workflow_id": second["id"]}, headers=headers_a
    ).json()
    client.patch(
        f"/api/v1/replays/{failed['id']}",
        json={"status": "failed", "error_message": "element not found"},
        headers=headers_a,
    )

    overview = client.get("/api/v1/overview", headers=headers_a)
    assert overview.status_code == 200, overview.text
    body = overview.json()
    assert body["workflow_count"] == 2
    assert body["replay_count"] == 2
    assert body["replay_succeeded_count"] == 1
    assert body["replay_failed_count"] == 1
    assert body["replay_active_count"] == 0
    assert body["share_count"] == 1
    assert body["shared_with_me_count"] == 0
    assert len(body["recent_workflows"]) == 2
    assert len(body["recent_replays"]) == 2
    assert {item["workflow_name"] for item in body["recent_replays"]} == {
        "First",
        "Second",
    }

    overview_b = client.get(
        "/api/v1/overview", headers=auth_headers(token_b)
    ).json()
    assert overview_b["workflow_count"] == 0
    assert overview_b["shared_with_me_count"] == 1


def test_overview_requires_auth(client):
    assert client.get("/api/v1/overview").status_code == 401


def test_overview_counts_active_replays(client):
    token, _ = register(client)
    headers = auth_headers(token)
    workflow = create_workflow(client, headers, actions=[click_action()])
    run = client.post(
        "/api/v1/replays", json={"workflow_id": workflow["id"]}, headers=headers
    ).json()
    client.patch(
        f"/api/v1/replays/{run['id']}", json={"status": "running"}, headers=headers
    )
    overview = client.get("/api/v1/overview", headers=headers).json()
    assert overview["replay_active_count"] == 1
    assert overview["replay_count"] == 1
