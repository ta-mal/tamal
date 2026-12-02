"""Write the contract's OpenAPI file, or check that the committed one is current.

uv run python -m tamal_mock_api.export_openapi           # write
uv run python -m tamal_mock_api.export_openapi --check   # exit 1 if stale
"""

import json
import sys
from pathlib import Path

from tamal_mock_api.app import app

TARGET = Path(__file__).resolve().parents[4] / "packages/api-contracts/openapi/tamal.v1.json"


def render() -> str:
    return json.dumps(app.openapi(), indent=2, ensure_ascii=False, sort_keys=True) + "\n"


def main(argv: list[str]) -> int:
    text = render()
    if "--check" in argv:
        if not TARGET.exists() or TARGET.read_text(encoding="utf-8") != text:
            print(f"{TARGET} is stale: run `uv run python -m tamal_mock_api.export_openapi`")
            return 1
        return 0
    TARGET.parent.mkdir(parents=True, exist_ok=True)
    TARGET.write_text(text, encoding="utf-8")
    print(f"wrote {TARGET}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
