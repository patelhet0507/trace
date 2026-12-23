import threading
import time
from collections.abc import Callable
from functools import lru_cache

from app.core.config import get_settings


class FixedWindowRateLimiter:
    """Small in-process limiter for the MVP.

    Correct for a single API process. Multi-instance deployments should back
    this with Redis; this limitation is documented in docs/SHARING.md.
    """

    def __init__(
        self,
        limit: int,
        window_seconds: int = 60,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if limit < 1:
            raise ValueError("limit must be positive")
        self.limit = limit
        self.window_seconds = window_seconds
        self._clock = clock
        self._lock = threading.Lock()
        self._buckets: dict[str, tuple[float, int]] = {}

    def allow(self, key: str) -> bool:
        now = self._clock()
        with self._lock:
            window_start, count = self._buckets.get(key, (now, 0))
            if now - window_start >= self.window_seconds:
                window_start, count = now, 0
            if count >= self.limit:
                self._buckets[key] = (window_start, count)
                return False
            self._buckets[key] = (window_start, count + 1)
            if len(self._buckets) > 10_000:
                self._buckets = {
                    bucket_key: value
                    for bucket_key, value in self._buckets.items()
                    if now - value[0] < self.window_seconds
                }
            return True

    def reset(self) -> None:
        with self._lock:
            self._buckets.clear()


@lru_cache
def get_share_limiter() -> FixedWindowRateLimiter:
    return FixedWindowRateLimiter(
        get_settings().share_rate_limit_per_minute, window_seconds=60
    )
