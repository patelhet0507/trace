from typing import Annotated

from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app.core.config import Settings, get_settings
from app.core.errors import ApiError
from app.core.security import InvalidCredentialsError, decode_access_token
from app.db.session import get_db
from app.models import User
from app.services.rate_limit import FixedWindowRateLimiter, get_share_limiter

_bearer = HTTPBearer(auto_error=False)


def _user_from_credentials(
    credentials: HTTPAuthorizationCredentials | None,
    db: Session,
    settings: Settings,
    *,
    required: bool,
) -> User | None:
    if credentials is None:
        if required:
            raise ApiError(401, "authentication_required", "Authentication required")
        return None
    try:
        user_id = decode_access_token(credentials.credentials, settings)
    except InvalidCredentialsError:
        raise ApiError(401, "invalid_token", "Invalid or expired access token") from None
    user = db.get(User, user_id)
    if user is None or not user.is_active:
        raise ApiError(401, "invalid_token", "Invalid or expired access token")
    return user


def get_current_user(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> User:
    user = _user_from_credentials(credentials, db, settings, required=True)
    assert user is not None
    return user


def get_optional_current_user(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)],
    db: Annotated[Session, Depends(get_db)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> User | None:
    return _user_from_credentials(credentials, db, settings, required=False)


def share_rate_limit(
    request: Request,
    limiter: Annotated[FixedWindowRateLimiter, Depends(get_share_limiter)],
) -> None:
    key = request.client.host if request.client else "unknown"
    if not limiter.allow(key):
        raise ApiError(
            429,
            "rate_limited",
            "Too many share link requests. Try again shortly.",
        )


DbSession = Annotated[Session, Depends(get_db)]
CurrentUser = Annotated[User, Depends(get_current_user)]
OptionalUser = Annotated[User | None, Depends(get_optional_current_user)]
SettingsDep = Annotated[Settings, Depends(get_settings)]
ShareRateLimit = Annotated[None, Depends(share_rate_limit)]
