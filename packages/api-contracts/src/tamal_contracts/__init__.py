"""Tamal API contract (v0.34). See docs/tamal/03-api-contract.md.

Both versions are counted from the note files in `changes/`, never typed (TM-1931,
`tamal_contracts.versions`): a contract change adds `changes/contract/TM-<n>.md`, and a change that
needs a newer tablet app adds `changes/min_app/TM-<n>.md`.
"""

from tamal_contracts.versions import version as _version

API_VERSION = _version("contract")
MIN_APP_VERSION = _version("min_app")
