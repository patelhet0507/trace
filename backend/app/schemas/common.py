from typing import Any

from pydantic import BaseModel, ConfigDict


class APIModel(BaseModel):
    model_config = ConfigDict(extra="forbid", from_attributes=True)


class ErrorBody(BaseModel):
    code: str
    message: str
    details: list[Any] | None = None


class ErrorEnvelope(BaseModel):
    error: ErrorBody
