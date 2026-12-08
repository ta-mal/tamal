"""The real Tamal API under `/v1` (docs/tamal/03-api-contract.md). One module per domain."""

import os

from fastapi import APIRouter

from . import core, device_admin, devices, pos_config, pos_push, pos_sync, sales_review

# At startup: a malformed POS setting or an ambiguous secret version stops the service here.
pos_config.check_environment(os.environ)

router = APIRouter(prefix="/v1")
router.include_router(core.router)
router.include_router(devices.router)  # TM-141: pairing by QR (Guillermo's, mounted here)
router.include_router(device_admin.router)  # TM-159: list and un-pair devices
router.include_router(pos_sync.router)
router.include_router(pos_push.router)  # its own router: a push is never answered 426
router.include_router(sales_review.router)  # #312: held sales and the Tamal start date
