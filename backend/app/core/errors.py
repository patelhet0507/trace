from typing import Any


class ApiError(Exception):
    """A safe, client-facing error. Never carries internal details."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        details: list[Any] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details


def not_found(resource: str = "Resource") -> ApiError:
    return ApiError(404, "not_found", f"{resource} not found")


def share_unavailable() -> ApiError:
    """Deliberately identical for unknown, expired and revoked tokens."""
    return ApiError(404, "share_unavailable", "This share link is invalid, expired or revoked")
