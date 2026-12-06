"""Lightweight user authentication endpoints (patient01 / patient02 / patient03)."""

from __future__ import annotations

from fastapi import APIRouter, Header, HTTPException

from app.db import db
from app.models.schemas import AuthLoginRequest, AuthLoginResponse, AuthUser

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _extract_bearer(authorization: str | None) -> str:
    if not authorization:
        return ""
    parts = authorization.strip().split(" ", 1)
    if len(parts) == 2 and parts[0].lower() == "bearer":
        return parts[1].strip()
    return authorization.strip()


@router.post("/login", response_model=AuthLoginResponse)
def login(payload: AuthLoginRequest) -> AuthLoginResponse:
    """Authenticate a preset rehabilitation user and return a session token."""
    user = db.authenticate_user(payload.username, payload.password)
    if user is None:
        raise HTTPException(status_code=401, detail="账号或密码错误")
    token = db.create_auth_token(user["userId"])
    return AuthLoginResponse(token=token, user=AuthUser.model_validate(user))


@router.get("/me", response_model=AuthUser)
def get_current_user(
    authorization: str | None = Header(default=None),
) -> AuthUser:
    """Validate bearer token and return the active user profile."""
    token = _extract_bearer(authorization)
    user = db.get_user_by_token(token)
    if user is None:
        raise HTTPException(status_code=401, detail="登录已失效，请重新登录")
    return AuthUser.model_validate(user)


@router.post("/logout")
def logout(
    authorization: str | None = Header(default=None),
) -> dict[str, bool]:
    """Revoke the active bearer token."""
    token = _extract_bearer(authorization)
    db.revoke_auth_token(token)
    return {"loggedOut": True}
