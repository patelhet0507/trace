from datetime import UTC, datetime


def utcnow() -> datetime:
    return datetime.now(UTC)


def as_utc(value: datetime | None) -> datetime | None:
    """SQLite drops timezone info; all stored timestamps are UTC by contract."""
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


def iso(value: datetime | None) -> str | None:
    normalized = as_utc(value)
    return normalized.isoformat().replace("+00:00", "Z") if normalized else None


def iso_required(value: datetime) -> str:
    result = iso(value)
    if result is None:  # pragma: no cover - defensive
        raise ValueError("expected a timestamp")
    return result
