"""Who may act on the held list and the Tamal start date, as the real API answers today (#346).

The real API ships ERMO's stricter proposed answers (`mermia_api.pos.sales_rules`: `ownerdate`
and `warn`), and the mock answers the same, with the same codes and words:

- an owner or admin clears any hold and sets the date;
- a manager clears a hold except one they took part in (`CANNOT_CLEAR_OWN_ES`), one an unproven
  PIN is behind (`UNVERIFIED_ES`), or any when their account has no staff row linked at the
  location (`UNLINKED_ES`); they acknowledge a `merged_away` row, and never set the date
  (`CANNOT_SET_ES`);
- support and the POS roles read only (`ROLE_NOT_ALLOWED_ES`); a PIN session never acts
  (`ACCOUNT_NEEDED_ES`).

Tokens: `mock-manager` is Marisol, the demo manager, linked to her PIN at the demo location (what
`GET /v1/me` answers as `staff_id`). `mock-manager-unlinked` is a manager whose account has no PIN
linked yet, which is every manager on the real API until the staff API links them (#157).
"""

from dataclasses import dataclass
from uuid import UUID

from tamal_contracts import sales_review as s
from tamal_contracts.common import ErrorCode
from tamal_contracts.permissions import Role
from tamal_mock_api import demo
from tamal_mock_api.kit import ApiError

UNLINKED_TOKEN = "mock-manager-unlinked"
_APPROVERS = frozenset({Role.owner, Role.admin, Role.manager})
_DATE_SETTERS = frozenset({Role.owner, Role.admin})


@dataclass(frozen=True, slots=True)
class Refusal:
    code: ErrorCode
    message: str
    message_es: str

    def error(self) -> ApiError:
        return ApiError(403, self.code, self.message, self.message_es)


ACCOUNT_NEEDED = Refusal(
    ErrorCode.forbidden,
    "a PIN session may not approve sales or set the start date: use your account",
    s.ACCOUNT_NEEDED_ES,
)
ROLE_NOT_ALLOWED = Refusal(
    ErrorCode.role_not_allowed, "this role may not do this at this location", s.ROLE_NOT_ALLOWED_ES
)
OWN_HOLD = Refusal(
    ErrorCode.cannot_clear_own_hold,
    "the hold came from a change the caller took part in",
    s.CANNOT_CLEAR_OWN_ES,
)
UNVERIFIED = Refusal(
    ErrorCode.cannot_clear_own_hold,
    "no PIN proves who did a change behind the hold: only an owner or admin clears it",
    s.UNVERIFIED_ES,
)
UNLINKED = Refusal(
    ErrorCode.cannot_clear_own_hold,
    "the caller's account has no staff row at this location: taking part can't be ruled out",
    s.UNLINKED_ES,
)
DATE_OWNER_ONLY = Refusal(
    ErrorCode.role_not_allowed, "only an owner or admin sets the start date", s.CANNOT_SET_ES
)


@dataclass(frozen=True, slots=True)
class Caller:
    role: Role
    pin: bool
    staff: frozenset[UUID] = frozenset()
    """The caller's own POS staff rows (their PIN), all of the demo location in the mock."""

    def act_refusal(self, action: s.ReviewAction, own: Refusal | None = None) -> Refusal | None:
        """Why this caller may not clear or acknowledge a row (None: they may). `own`: why the
        hold may be theirs (`own`), which stops a manager's clear only."""
        if self.pin:
            return ACCOUNT_NEEDED
        if self.role not in _APPROVERS:
            return ROLE_NOT_ALLOWED
        if action is s.ReviewAction.clear and self.role is Role.manager and own is not None:
            return own
        return None

    def own(self, took_part: frozenset[UUID], *, unverified: bool) -> Refusal | None:
        """Why a held order or shift may be this caller's (None: it is not), in the real API's
        order: they took part, an unproven PIN is behind it, no PIN of theirs is linked here."""
        if took_part & self.staff:
            return OWN_HOLD
        if unverified:
            return UNVERIFIED
        if not self.staff:
            return UNLINKED
        return None

    def clear_refusal(self, took_part: frozenset[UUID], *, unverified: bool) -> Refusal | None:
        return self.act_refusal(s.ReviewAction.clear, self.own(took_part, unverified=unverified))

    def set_refusal(self) -> Refusal | None:
        if self.pin:
            return ACCOUNT_NEEDED
        if self.role in _DATE_SETTERS:
            return None
        return DATE_OWNER_ONLY if self.role in _APPROVERS else ROLE_NOT_ALLOWED


def refuse(refusal: Refusal | None) -> None:
    if refusal is not None:
        raise refusal.error()


def account(token: str) -> Caller:
    """The person behind a `mock-<role>` token (or `mock-manager-unlinked`); else the owner."""
    if token == UNLINKED_TOKEN:
        return Caller(role=Role.manager, pin=False)
    role = Role.owner
    if token.startswith("mock-") and token[5:] in Role.__members__:
        role = Role(token[5:])
    staff = demo.me(role).staff_id
    return Caller(role=role, pin=False, staff=frozenset() if staff is None else frozenset({staff}))
