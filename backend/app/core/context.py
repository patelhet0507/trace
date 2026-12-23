from dataclasses import dataclass

from fastapi import Request


@dataclass(frozen=True)
class RequestContext:
    ip_address: str | None
    user_agent: str | None


def request_context(request: Request) -> RequestContext:
    ip_address = request.client.host if request.client else None
    user_agent = request.headers.get("user-agent")
    return RequestContext(
        ip_address=ip_address[:64] if ip_address else None,
        user_agent=user_agent[:512] if user_agent else None,
    )
