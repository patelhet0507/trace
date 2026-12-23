from fastapi import APIRouter

from app.api.deps import CurrentUser, DbSession
from app.schemas.stats import OverviewStatsOut
from app.services.stats import overview_stats

router = APIRouter(prefix="/overview", tags=["overview"])


@router.get("", response_model=OverviewStatsOut)
def overview(user: CurrentUser, db: DbSession) -> OverviewStatsOut:
    return overview_stats(db, user)
