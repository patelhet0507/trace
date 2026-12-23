import base64
import hashlib
import hmac
import secrets
import uuid
from datetime import datetime, timedelta
from urllib.parse import urlsplit

import jwt

from app.core.config import Settings
from app.core.time import utcnow

# ---------------------------------------------------------------------------
# Password hashing (scrypt from the standard library; per-password salt)
# ---------------------------------------------------------------------------

_SCRYPT_N = 2**14
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 32
_SCRYPT_MAXMEM = 64 * 1024 * 1024


class InvalidCredentialsError(Exception):
    """Raised when a bearer token cannot be trusted."""


class InvalidShareTokenError(Exception):
    """Raised when a share token is malformed."""


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _unb64(value: str) -> bytes:
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        dklen=_SCRYPT_DKLEN,
        maxmem=_SCRYPT_MAXMEM,
    )
    return f"scrypt${_SCRYPT_N}${_SCRYPT_R}${_SCRYPT_P}${_b64(salt)}${_b64(digest)}"


def verify_password(password: str, encoded: str) -> bool:
    try:
        scheme, n_raw, r_raw, p_raw, salt_raw, digest_raw = encoded.split("$")
        if scheme != "scrypt":
            return False
        n, r, p = int(n_raw), int(r_raw), int(p_raw)
        # Only accept our own bounded parameters, never attacker-controlled cost.
        if (n, r, p) != (_SCRYPT_N, _SCRYPT_R, _SCRYPT_P):
            return False
        salt = _unb64(salt_raw)
        expected = _unb64(digest_raw)
        actual = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=n,
            r=r,
            p=p,
            dklen=len(expected),
            maxmem=_SCRYPT_MAXMEM,
        )
        return hmac.compare_digest(actual, expected)
    except (ValueError, TypeError):
        return False


# A real hash used to equalize timing when the email does not exist.
_DUMMY_HASH = hash_password("not-a-real-password")


def dummy_password_check(password: str) -> None:
    verify_password(password, _DUMMY_HASH)


# ---------------------------------------------------------------------------
# JWT access tokens
# ---------------------------------------------------------------------------


def create_access_token(user_id: uuid.UUID, settings: Settings) -> tuple[str, datetime]:
    now = utcnow()
    expires_at = now + timedelta(minutes=settings.access_token_ttl_minutes)
    payload = {
        "sub": str(user_id),
        "iat": now,
        "exp": expires_at,
        "type": "access",
        "iss": "trace-api",
    }
    token = jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)
    return token, expires_at


def decode_access_token(token: str, settings: Settings) -> uuid.UUID:
    try:
        payload = jwt.decode(
            token,
            settings.jwt_secret,
            algorithms=[settings.jwt_algorithm],
            issuer="trace-api",
            options={"require": ["exp", "iat", "sub"]},
        )
        if payload.get("type") != "access":
            raise InvalidCredentialsError("wrong token type")
        return uuid.UUID(str(payload["sub"]))
    except (jwt.PyJWTError, ValueError, KeyError) as exc:
        raise InvalidCredentialsError("invalid access token") from exc


# ---------------------------------------------------------------------------
# Share tokens: 256 bits of entropy, only an HMAC of the token is stored.
# ---------------------------------------------------------------------------

SHARE_TOKEN_MIN_LENGTH = 32
SHARE_TOKEN_MAX_LENGTH = 256
_ALLOWED_TOKEN_CHARS = frozenset(
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-"
)


def generate_share_token() -> str:
    return secrets.token_urlsafe(32)


def looks_like_share_token(token: str) -> bool:
    return (
        isinstance(token, str)
        and SHARE_TOKEN_MIN_LENGTH <= len(token) <= SHARE_TOKEN_MAX_LENGTH
        and all(char in _ALLOWED_TOKEN_CHARS for char in token)
    )


def hash_share_token(token: str, pepper: str) -> str:
    """HMAC-SHA256 so a database leak alone cannot recover share tokens."""
    if not looks_like_share_token(token):
        raise InvalidShareTokenError("malformed share token")
    return hmac.new(pepper.encode("utf-8"), token.encode("utf-8"), hashlib.sha256).hexdigest()


# ---------------------------------------------------------------------------
# URL / origin helpers
# ---------------------------------------------------------------------------

_HTTP_SCHEMES = {"http", "https"}


def _has_control_chars(value: str) -> bool:
    return any(ord(char) < 0x20 or ord(char) == 0x7F for char in value)


def normalized_origin(value: str) -> str | None:
    """Return a normalized http(s) origin, or None if the value is unsafe."""
    if not isinstance(value, str) or not value or len(value) > 2048:
        return None
    if _has_control_chars(value):
        return None
    try:
        parts = urlsplit(value.strip())
        if parts.scheme.lower() not in _HTTP_SCHEMES or not parts.hostname:
            return None
        if parts.username is not None or parts.password is not None:
            return None
        if parts.query or parts.fragment:
            return None
        if parts.path not in ("", "/"):
            return None
        port = parts.port
        scheme = parts.scheme.lower()
        host = parts.hostname.lower()
        if ":" in host:  # IPv6
            host = f"[{host}]"
        if port is None or (scheme == "https" and port == 443) or (scheme == "http" and port == 80):
            return f"{scheme}://{host}"
        return f"{scheme}://{host}:{port}"
    except ValueError:
        return None


def is_safe_http_url(value: str) -> bool:
    if not isinstance(value, str) or not value or len(value) > 2048:
        return False
    if _has_control_chars(value):
        return False
    try:
        parts = urlsplit(value)
        if parts.scheme.lower() not in _HTTP_SCHEMES or not parts.hostname:
            return False
        if parts.username is not None or parts.password is not None:
            return False
        return True
    except ValueError:
        return False


def url_origin(value: str) -> str | None:
    if not is_safe_http_url(value):
        return None
    try:
        parts = urlsplit(value)
        base = f"{parts.scheme.lower()}://{parts.netloc.lower()}"
        return normalized_origin(base)
    except ValueError:
        return None
