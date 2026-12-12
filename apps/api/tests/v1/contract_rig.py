"""TM-150: what the conformance tests share: the contract file, its operations, and checks of a real
answer against the contract's own schema (not against the Python models, which could drift in
step with the route)."""

import json
import re
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator, FormatChecker

CONTRACT_FILE = Path(__file__).parents[4] / "packages/api-contracts/openapi/tamal.v1.json"
METHODS = ("get", "post", "put", "patch", "delete")
Op = tuple[str, str]
"""(METHOD, path template), the way an operation is named in both OpenAPI documents."""

# Keys that describe a schema without changing what it accepts.
_NOTES = {"title", "description", "examples", "example", "default", "deprecated"}


def contract() -> dict[str, Any]:
    doc: dict[str, Any] = json.loads(CONTRACT_FILE.read_text())
    return doc


def operations(doc: dict[str, Any]) -> dict[Op, dict[str, Any]]:
    return {
        (method.upper(), path): op
        for path, item in doc["paths"].items()
        for method, op in item.items()
        if method in METHODS
    }


def body_schema(op: dict[str, Any], code: str) -> dict[str, Any] | None:
    """The JSON schema of the answer with status `code`, if the operation says one."""
    content = op.get("responses", {}).get(code, {}).get("content", {})
    schema: dict[str, Any] | None = content.get("application/json", {}).get("schema")
    return schema


def request_schema(op: dict[str, Any]) -> dict[str, Any] | None:
    content = op.get("requestBody", {}).get("content", {})
    schema: dict[str, Any] | None = content.get("application/json", {}).get("schema")
    return schema


def errors(doc: dict[str, Any], schema: dict[str, Any], instance: Any) -> list[str]:
    """What is wrong with `instance` under `schema`, one line each (empty: it conforms)."""
    # Without the rfc3339-validator package a `date-time` is never checked, and an instant with
    # no UTC offset would pass: the contract promises one.
    assert "date-time" in FormatChecker().checkers, "install rfc3339-validator"
    wrapped = {"$id": "urn:tamal", "components": doc["components"], **schema}
    validator = Draft202012Validator(wrapped, format_checker=FormatChecker())
    return [
        f"{'/'.join(str(p) for p in e.absolute_path) or '<body>'}: {e.message[:160]}"
        for e in sorted(validator.iter_errors(instance), key=lambda e: list(map(str, e.path)))
    ]


def shape(doc: dict[str, Any], schema: Any, seen: tuple[str, ...] = ()) -> Any:
    """What `schema` accepts, with every `$ref` followed and every note left out, so two
    documents that name their components differently still compare equal. A component met again
    inside itself stays as its name."""
    if isinstance(schema, list):
        return [shape(doc, s, seen) for s in schema]
    if not isinstance(schema, dict):
        return schema
    ref = schema.get("$ref")
    if isinstance(ref, str):
        if ref in seen:
            return {"$ref": ref.rsplit("/", 1)[-1]}
        node: Any = doc
        for part in ref.removeprefix("#/").split("/"):
            node = node[part.replace("~1", "/").replace("~0", "~")]
        return shape(doc, node, (*seen, ref))
    out: dict[str, Any] = {}
    for key, value in schema.items():
        if key in _NOTES or key.startswith("x-"):
            continue
        if key in ("required", "enum"):
            out[key] = sorted(map(str, value))
        elif key == "properties":
            out[key] = {name: shape(doc, s, seen) for name, s in value.items()}
        else:
            out[key] = shape(doc, value, seen)
    return out


def concrete(path: str, **ids: str) -> str:
    """A path template with its `{names}` filled from `ids`."""
    return re.sub(r"\{(\w+)\}", lambda m: ids[m.group(1)], path)
