"""The real Tamal API under `/v1` (docs/tamal/03-api-contract.md). One module per domain."""

from fastapi import APIRouter

from . import core, pos_push, pos_sync

router = APIRouter(prefix="/v1")
router.include_router(core.router)
router.include_router(pos_sync.router)
router.include_router(pos_push.router)  # its own router: a push is never answered 426
