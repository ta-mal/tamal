"""Invites a member to Supabase Auth (TM-152): `POST {TAMAL_SUPABASE_URL}/auth/v1/invite`.

The service role key (TAMAL_SUPABASE_SERVICE_ROLE_KEY) is read when the first invitation is made,
so a run that invites nobody needs neither variable. The key, the email and the response body are
never put in an error: only the HTTP status and Supabase's error code.
"""

from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from typing import Protocol
from uuid import UUID

URL_VAR = "TAMAL_SUPABASE_URL"
KEY_VAR = "TAMAL_SUPABASE_SERVICE_ROLE_KEY"
TIMEOUT = 15


class InviteError(Exception):
    """The invitation could not be sent; the run is rolled back."""


class Inviter(Protocol):
    def invite(self, email: str) -> UUID:
        """Sends the invitation and returns the id of the Supabase Auth user."""
        ...


class SupabaseInviter:
    # shortcut: urllib (httpx2 is a dev-only dependency of apps/api), no retries; a failed
    # invitation rolls the run back and the operator reruns it.
    def invite(self, email: str) -> UUID:
        url, key = os.environ.get(URL_VAR), os.environ.get(KEY_VAR)
        if not url or not key:
            raise InviteError(f"set {URL_VAR} and {KEY_VAR} to invite members")
        if not url.startswith(("http://", "https://")):
            raise InviteError(f"{URL_VAR} must be an http(s) URL")
        request = urllib.request.Request(
            url.rstrip("/") + "/auth/v1/invite",
            data=json.dumps({"email": email}).encode(),
            headers={
                "apikey": key,
                "Authorization": f"Bearer {key}",
                "Content-Type": "application/json",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
                return UUID(json.load(response)["id"])
        except urllib.error.HTTPError as e:
            code = _error_code(e)
            raise InviteError(
                f"Supabase Auth refused the invitation (HTTP {e.code}{code})"
            ) from None
        except (OSError, ValueError, KeyError, TypeError):
            raise InviteError(
                "the invitation failed: no usable answer from Supabase Auth"
            ) from None


def _error_code(e: urllib.error.HTTPError) -> str:
    try:
        code = json.load(e).get("error_code")
    except (OSError, ValueError, AttributeError):
        return ""
    return f", {code}" if isinstance(code, str) else ""
