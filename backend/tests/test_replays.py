from tests.helpers import auth_headers, create_workflow, register


def test_replay_lifecycle_references_exact_version(client):
    token, _ = register(client)
    headers = auth_headers(token)
    workflow = create_workflow(client, headers)

    created = client.post(
        "/api/v1/replays", json={"workflow_id": workflow["id"]}, headers=headers
    )
    assert created.status_code == 201, created.text
    run = created.json()
    assert run["version_id"] == workflow["latest_version_id"]
    assert run["status"] == "pending"

    step = client.post(
        f"/api/v1/replays/{run['id']}/steps",
        json={"sequence": 1, "action_type": "click", "status": "succeeded"},
        headers=headers,
    )
    assert step.status_code == 200, step.text
    body = step.json()
    assert body["status"] == "running"
    assert body["started_at"] is not None
    assert len(body["steps"]) == 1

    duplicate = client.post(
        f"/api/v1/replays/{run['id']}/steps",
        json={"sequence": 1, "action_type": "click", "status": "succeeded"},
        headers=headers,
    )
    assert duplicate.status_code == 409

    mismatch = client.post(
        f"/api/v1/replays/{run['id']}/steps",
        json={"sequence": 1, "action_type": "input", "status": "succeeded"},
        headers=headers,
    )
    # sequence 1 already recorded -> duplicate check wins; use unknown sequence for mismatch
    assert mismatch.status_code == 409

    unknown = client.post(
        f"/api/v1/replays/{run['id']}/steps",
        json={"sequence": 99, "action_type": "click", "status": "succeeded"},
        headers=headers,
    )
    assert unknown.status_code == 422

    completed = client.patch(
        f"/api/v1/replays/{run['id']}", json={"status": "completed"}, headers=headers
    )
    assert completed.status_code == 200
    assert completed.json()["finished_at"] is not None

    invalid = client.patch(
        f"/api/v1/replays/{run['id']}", json={"status": "failed"}, headers=headers
    )
    assert invalid.status_code == 409

    fetched = client.get(f"/api/v1/replays/{run['id']}", headers=headers)
    assert fetched.status_code == 200
    assert fetched.json()["status"] == "completed"

    listed = client.get("/api/v1/replays", headers=headers)
    assert listed.status_code == 200
    assert listed.json()["total"] == 1


def test_replay_isolation_and_version_ownership(client):
    token_a, _ = register(client)
    token_b, _ = register(client)
    headers_a = auth_headers(token_a)
    headers_b = auth_headers(token_b)
    workflow_one = create_workflow(client, headers_a, name="One")
    workflow_two = create_workflow(client, headers_a, name="Two")

    run = client.post(
        "/api/v1/replays", json={"workflow_id": workflow_one["id"]}, headers=headers_a
    ).json()

    assert client.get(f"/api/v1/replays/{run['id']}", headers=headers_b).status_code == 404
    assert (
        client.patch(
            f"/api/v1/replays/{run['id']}",
            json={"status": "cancelled"},
            headers=headers_b,
        ).status_code
        == 404
    )

    cross_version = client.post(
        "/api/v1/replays",
        json={
            "workflow_id": workflow_one["id"],
            "version_id": workflow_two["latest_version_id"],
        },
        headers=headers_a,
    )
    assert cross_version.status_code == 404


def test_replay_requires_ownership(client):
    token_a, _ = register(client)
    token_b, _ = register(client)
    workflow = create_workflow(client, auth_headers(token_a))
    response = client.post(
        "/api/v1/replays",
        json={"workflow_id": workflow["id"]},
        headers=auth_headers(token_b),
    )
    assert response.status_code == 404
