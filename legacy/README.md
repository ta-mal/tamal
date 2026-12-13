# legacy/

Parked code from the agent-first plan. It is not in the uv workspace, not in mypy's `mypy_path`, and
not linted, type-checked or tested by CI. History is kept (moved with `git mv`).

| Folder | What it is | Python package |
|---|---|---|
| `eval/` | Agno eval harness: tool / args / numbers scores, Langfuse traces (`mermia-eval` CLI) | `mermia_eval` |
| `mock-rpc/` | Mock server for the 11 read RPCs, answered from `packages/contracts/tests/examples/rpc/` | `mermia_mock_rpc` |

## Why parked

Tamal is now a POS + ERP app. The WhatsApp assistant returns in v1.1, probably in another shape, so
this code should not slow every check until then. The agent contracts in `packages/contracts` and the
Soft Restaurant / CFDI parsers stay where they are (the ERP reuses the parsers).

## How to revive one

1. `git mv legacy/<name> apps/<name>` (`eval` or `mock-rpc`).
2. Root `pyproject.toml`: add `"apps/<name>"` to `[tool.uv.workspace] members` and
   `"$MYPY_CONFIG_FILE_DIR/apps/<name>/src"` to `[tool.mypy] mypy_path`.
3. `uv lock && uv sync --all-packages --all-groups`.
4. Restore the `.gitignore` entry `apps/eval/out/` (eval only). CI needs no change: it runs
   `uv sync --locked --all-packages` and `uv run pytest`, which pick up members and `testpaths = ["apps", "packages"]`.
5. Check it still passes `ruff`, `mypy` and `pytest`; it drifted while parked. Fix the paths inside its README.
