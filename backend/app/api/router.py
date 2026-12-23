from fastapi import APIRouter

from app.api.routes import auth, replays, shares, stats, workflows

api_router = APIRouter()
api_router.include_router(auth.router)
api_router.include_router(workflows.router)
api_router.include_router(shares.router)
api_router.include_router(replays.router)
api_router.include_router(stats.router)
