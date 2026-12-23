from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.config import Settings
from app.core.errors import ApiError
from app.core.security import (
    create_access_token,
    dummy_password_check,
    hash_password,
    verify_password,
)
from app.models import User
from app.schemas.auth import RegisterRequest, TokenResponse, UserOut


def user_out(user: User) -> UserOut:
    return UserOut(
        id=user.id,
        email=user.email,
        display_name=user.display_name,
        created_at=user.created_at,
    )


def register_user(db: Session, payload: RegisterRequest) -> User:
    email = str(payload.email).strip().lower()
    existing = db.scalar(select(User).where(func.lower(User.email) == email))
    if existing is not None:
        raise ApiError(409, "email_in_use", "An account with this email already exists")
    user = User(
        email=email,
        display_name=payload.display_name.strip(),
        password_hash=hash_password(payload.password),
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


def authenticate_user(db: Session, email: str, password: str) -> User:
    user = db.scalar(select(User).where(func.lower(User.email) == email.strip().lower()))
    if user is None:
        dummy_password_check(password)
        raise ApiError(401, "invalid_credentials", "Invalid email or password")
    if not verify_password(password, user.password_hash):
        raise ApiError(401, "invalid_credentials", "Invalid email or password")
    if not user.is_active:
        raise ApiError(403, "account_disabled", "This account is disabled")
    return user


def issue_token(user: User, settings: Settings) -> TokenResponse:
    token, expires_at = create_access_token(user.id, settings)
    return TokenResponse(
        access_token=token,
        expires_at=expires_at,
        user=user_out(user),
    )


def update_profile(db: Session, user: User, display_name: str) -> User:
    cleaned = display_name.strip()
    if not cleaned:
        raise ApiError(422, "invalid_display_name", "Display name must not be blank")
    user.display_name = cleaned
    db.commit()
    db.refresh(user)
    return user


def change_password(
    db: Session, user: User, current_password: str, new_password: str
) -> None:
    if not verify_password(current_password, user.password_hash):
        raise ApiError(401, "invalid_password", "Current password is incorrect")
    if verify_password(new_password, user.password_hash):
        raise ApiError(422, "password_unchanged", "Choose a different password")
    user.password_hash = hash_password(new_password)
    db.commit()
