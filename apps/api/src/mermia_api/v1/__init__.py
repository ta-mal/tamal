"""The real Tamal API under `/v1` (docs/tamal/03-api-contract.md). One module per domain."""

from fastapi import APIRouter

from . import core

router = APIRouter(prefix="/v1")
router.include_router(core.router)
