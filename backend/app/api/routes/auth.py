from fastapi import APIRouter, Request, Response, status

from app.api.deps import CurrentUser, DbSession, SettingsDep
from app.core.context import request_context
from app.schemas.auth import (
    ChangePasswordRequest,
    LoginRequest,
    RegisterRequest,
    TokenResponse,
    UpdateProfileRequest,
    UserOut,
)
from app.services.audit import record_audit
from app.services.auth import (
    authenticate_user,
    change_password,
    issue_token,
    register_user,
    update_profile,
    user_out,
)

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/register", response_model=TokenResponse, status_code=status.HTTP_201_CREATED)
def register(
    payload: RegisterRequest,
    request: Request,
    db: DbSession,
    settings: SettingsDep,
) -> TokenResponse:
    user = register_user(db, payload)
    record_audit(
        db,
        action="auth.registered",
        resource_type="user",
        resource_id=user.id,
        actor_user_id=user.id,
        context=request_context(request),
    )
    db.commit()
    return issue_token(user, settings)


@router.post("/login", response_model=TokenResponse)
def login(
    payload: LoginRequest,
    request: Request,
    db: DbSession,
    settings: SettingsDep,
) -> TokenResponse:
    user = authenticate_user(db, str(payload.email), payload.password)
    record_audit(
        db,
        action="auth.login",
        resource_type="user",
        resource_id=user.id,
        actor_user_id=user.id,
        context=request_context(request),
    )
    db.commit()
    return issue_token(user, settings)


@router.get("/me", response_model=UserOut)
def me(user: CurrentUser) -> UserOut:
    return user_out(user)


@router.patch("/me", response_model=UserOut)
def patch_me(
    payload: UpdateProfileRequest,
    request: Request,
    user: CurrentUser,
    db: DbSession,
) -> UserOut:
    updated = update_profile(db, user, payload.display_name)
    record_audit(
        db,
        action="auth.profile_updated",
        resource_type="user",
        resource_id=updated.id,
        actor_user_id=updated.id,
        context=request_context(request),
    )
    db.commit()
    return user_out(updated)


@router.post("/change-password", status_code=status.HTTP_204_NO_CONTENT)
def change_password_route(
    payload: ChangePasswordRequest,
    request: Request,
    user: CurrentUser,
    db: DbSession,
) -> Response:
    change_password(db, user, payload.current_password, payload.new_password)
    record_audit(
        db,
        action="auth.password_changed",
        resource_type="user",
        resource_id=user.id,
        actor_user_id=user.id,
        context=request_context(request),
    )
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
