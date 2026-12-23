from functools import lru_cache

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Runtime configuration. All environment variables use the TRACE_ prefix."""

    model_config = SettingsConfigDict(env_prefix="TRACE_", env_file=".env", extra="ignore")

    environment: str = "development"
    database_url: str = "sqlite:///./trace_dev.db"

    jwt_secret: str = "dev-only-jwt-secret-change-me"
    jwt_algorithm: str = "HS256"
    access_token_ttl_minutes: int = Field(default=60, ge=5, le=1440)

    share_token_pepper: str = "dev-only-share-pepper-change-me"
    share_default_ttl_hours: int = Field(default=168, ge=1, le=720)
    share_max_ttl_hours: int = Field(default=720, ge=1, le=8760)
    share_rate_limit_per_minute: int = Field(default=60, ge=1, le=10_000)

    public_web_origin: str = "http://localhost:5173"
    max_workflow_actions: int = Field(default=500, ge=1, le=5000)
    max_workflow_payload_bytes: int = Field(default=2_000_000, ge=1000)

    @property
    def is_production(self) -> bool:
        return self.environment.lower() == "production"

    def check_production_secrets(self) -> None:
        if not self.is_production:
            return
        weak = {
            "jwt_secret": self.jwt_secret,
            "share_token_pepper": self.share_token_pepper,
        }
        for name, value in weak.items():
            if "dev-only" in value or len(value) < 32:
                raise RuntimeError(
                    f"{name} must be a strong, unique secret in production"
                )


@lru_cache
def get_settings() -> Settings:
    return Settings()
