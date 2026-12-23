import json
import re
from datetime import datetime
from typing import Any

from app.core.config import Settings
from app.core.errors import ApiError
from app.core.security import is_safe_http_url, normalized_origin, url_origin

ALLOWED_ACTION_TYPES = frozenset(
    {
        "click",
        "dblclick",
        "input",
        "select",
        "checkbox",
        "radio",
        "scroll",
        "navigation",
        "spa_route",
        "key",
        "submit",
        "wait",
    }
)

INTERACTION_TYPES = frozenset(
    {"click", "dblclick", "input", "select", "checkbox", "radio", "key", "submit"}
)

FORBIDDEN_KEYS = frozenset(
    {
        "cookie",
        "cookies",
        "password",
        "passwd",
        "session",
        "sessionid",
        "authorization",
        "auth",
        "bearer",
        "token",
        "accesstoken",
        "refreshtoken",
        "idtoken",
        "secret",
        "clientsecret",
        "credential",
        "credentials",
        "apikey",
        "privatekey",
        "cvv",
        "cardnumber",
        "creditcard",
        "pan",
        "ssn",
        "otp",
        "onetimecode",
    }
)

_FORBIDDEN_SUFFIXES = (
    "cookie",
    "cookies",
    "password",
    "passwd",
    "secret",
    "accesstoken",
    "refreshtoken",
    "idtoken",
    "apikey",
    "sessionid",
    "authorization",
)

_ACTION_ID = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
_CONTROL_CHARS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_DANGEROUS_KEYS = frozenset({"__proto__", "constructor", "prototype"})
MAX_ERRORS = 25


def _key_problem(key: str) -> bool:
    normalized = re.sub(r"[^a-z0-9]", "", key.lower())
    if normalized in FORBIDDEN_KEYS:
        return True
    return any(
        normalized.endswith(suffix) and normalized != suffix for suffix in _FORBIDDEN_SUFFIXES
    )


def _scan_json(value: Any, path: str, depth: int, errors: list[str]) -> None:
    if len(errors) >= MAX_ERRORS:
        return
    if depth > 24:
        errors.append(f"{path}: maximum nesting depth exceeded")
        return
    if isinstance(value, dict):
        if len(value) > 200:
            errors.append(f"{path}: too many keys")
        for key, child in value.items():
            if not isinstance(key, str):
                errors.append(f"{path}: non-string key")
                continue
            child_path = f"{path}.{key}"
            if _key_problem(key):
                errors.append(f"{child_path}: forbidden credential-like key")
            if key in _DANGEROUS_KEYS:
                errors.append(f"{child_path}: dangerous key")
            _scan_json(child, child_path, depth + 1, errors)
    elif isinstance(value, list):
        if len(value) > 2000:
            errors.append(f"{path}: array too large")
            return
        for index, child in enumerate(value[:2001]):
            _scan_json(child, f"{path}[{index}]", depth + 1, errors)
    elif isinstance(value, str):
        if len(value) > 10_000:
            errors.append(f"{path}: string too long")
        if _CONTROL_CHARS.search(value):
            errors.append(f"{path}: control characters are not allowed")


def _parse_timestamp(value: Any) -> bool:
    if not isinstance(value, str) or len(value) > 40:
        return False
    try:
        datetime.fromisoformat(value.replace("Z", "+00:00"))
        return True
    except ValueError:
        return False


def validate_website_origin(origin: str) -> str:
    normalized = normalized_origin(origin)
    if not normalized:
        raise ApiError(
            422,
            "invalid_website_origin",
            "website_origin must be a normalized http(s) origin",
        )
    return normalized


def _validate_action(action: Any, index: int, errors: list[str]) -> None:
    path = f"actions[{index}]"
    if not isinstance(action, dict):
        errors.append(f"{path}: must be an object")
        return

    action_type = action.get("type")
    if action_type not in ALLOWED_ACTION_TYPES:
        errors.append(f"{path}.type: unsupported action type")
        return

    action_id = action.get("id")
    if not isinstance(action_id, str) or not _ACTION_ID.match(action_id):
        errors.append(f"{path}.id: must be a URL-safe id of 8-64 characters")

    sequence = action.get("sequence")
    if not isinstance(sequence, int) or isinstance(sequence, bool) or sequence < 0:
        errors.append(f"{path}.sequence: must be a non-negative integer")

    if not _parse_timestamp(action.get("timestamp")):
        errors.append(f"{path}.timestamp: must be an ISO-8601 timestamp")

    url = action.get("url")
    if not isinstance(url, str) or not is_safe_http_url(url):
        errors.append(f"{path}.url: must be an absolute http(s) URL without credentials")
    else:
        origin = action.get("origin")
        if not isinstance(origin, str) or normalized_origin(origin) != origin:
            errors.append(f"{path}.origin: must be a normalized http(s) origin")
        elif url_origin(url) != origin:
            errors.append(f"{path}.origin: must match the origin of url")

    viewport = action.get("viewport")
    if not isinstance(viewport, dict):
        errors.append(f"{path}.viewport: must be an object")
    else:
        width, height = viewport.get("width"), viewport.get("height")
        for name, value in (("width", width), ("height", height)):
            if (
                not isinstance(value, int)
                or isinstance(value, bool)
                or value < 1
                or value > 20_000
            ):
                errors.append(f"{path}.viewport.{name}: must be an integer between 1 and 20000")

    locators = action.get("locators")
    if not isinstance(locators, list) or len(locators) > 10:
        errors.append(f"{path}.locators: must be a list of at most 10 candidates")
    elif action_type in INTERACTION_TYPES and len(locators) == 0:
        errors.append(f"{path}.locators: at least one locator is required")
    else:
        for locator_index, locator in enumerate(locators):
            if not isinstance(locator, dict):
                errors.append(f"{path}.locators[{locator_index}]: must be an object")
                continue
            selector = locator.get("selector")
            if isinstance(selector, str) and selector.strip().lower().startswith(
                ("javascript:", "data:", "vbscript:")
            ):
                errors.append(f"{path}.locators[{locator_index}].selector: unsafe selector")

    if action_type in INTERACTION_TYPES and not isinstance(action.get("element"), dict):
        errors.append(f"{path}.element: element fingerprint is required")

    if action_type in {"input", "select"}:
        sensitive = action.get("sensitive", False)
        value_present = "value" in action
        if sensitive and value_present:
            errors.append(f"{path}.value: sensitive values must never be recorded")
        if value_present:
            value = action.get("value")
            if not isinstance(value, str) or len(value) > 5000:
                errors.append(f"{path}.value: must be a string of at most 5000 characters")
            if action.get("sensitive") is not False:
                errors.append(f"{path}.value: value requires sensitive=false")
            if action.get("valueIncluded") is not True:
                errors.append(f"{path}.value: value requires valueIncluded=true")
            if action.get("userApproved") is not True:
                errors.append(f"{path}.value: value requires explicit user approval")
        if action.get("valueIncluded") is True and not value_present:
            errors.append(f"{path}.value: valueIncluded requires the approved value")

    for key in ("element", "expectedPostCondition"):
        if key in action and action[key] is not None:
            _scan_json(action[key], f"{path}.{key}", 0, errors)

    _scan_json(
        {
            key: value
            for key, value in action.items()
            if key not in {"element", "expectedPostCondition"}
        },
        path,
        0,
        errors,
    )


def validate_actions(actions: Any, settings: Settings) -> list[dict[str, Any]]:
    """Strict structural + privacy validation for recorded actions.

    Mirrors the security-critical parts of packages/workflow-schema. The
    extension and web app validate the full schema; the API validates this
    defense-in-depth subset so it never stores credentials or unknown actions.
    """
    if not isinstance(actions, list) or not actions:
        raise ApiError(422, "invalid_actions", "actions must be a non-empty list")
    if len(actions) > settings.max_workflow_actions:
        raise ApiError(
            422,
            "invalid_actions",
            f"actions must contain at most {settings.max_workflow_actions} entries",
        )
    try:
        payload_size = len(json.dumps(actions).encode("utf-8"))
    except (TypeError, ValueError):
        raise ApiError(422, "invalid_actions", "actions must be JSON serializable") from None
    if payload_size > settings.max_workflow_payload_bytes:
        raise ApiError(422, "invalid_actions", "actions payload is too large")

    errors: list[str] = []
    seen_ids: set[str] = set()
    last_sequence = -1
    for index, action in enumerate(actions):
        _validate_action(action, index, errors)
        if isinstance(action, dict):
            action_id = action.get("id")
            if isinstance(action_id, str):
                if action_id in seen_ids:
                    errors.append(f"actions[{index}].id: duplicate action id")
                seen_ids.add(action_id)
            sequence = action.get("sequence")
            if isinstance(sequence, int) and not isinstance(sequence, bool):
                if sequence <= last_sequence:
                    errors.append(
                        f"actions[{index}].sequence: must be strictly increasing"
                    )
                last_sequence = max(last_sequence, sequence)
        if len(errors) >= MAX_ERRORS:
            break

    if errors:
        raise ApiError(
            422,
            "invalid_actions",
            "Workflow actions failed validation",
            details=errors[:MAX_ERRORS],
        )
    return actions
