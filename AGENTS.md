# AGENTS.md

## Build & Run

Use `mise` tasks (see `mise.toml` for definitions; `mise` adds `~/.blood/bin` to `PATH` automatically):

```sh
mise trust              # Trust mise.toml once per clone/worktree
mise install            # Install pinned node (26) and python (3.14)
mise run install-blood  # Install anomalyco/blood, or run blood update if present
```

Symlink a local copy of *Blood* v1.21 (`DOS/C/BLOOD/`) to `assets` before running native integration tests or `e2e`:

```sh
ln -s ~/.local/share/Steam/steamapps/common/Blood/DOS/C/BLOOD assets
```

Common tasks:

| Command | Action |
|---|---|
| `mise run check` | Typecheck and verify ownership (`blood check`) |
| `mise run lint` | Run soundness, style, and dead-code lints (`blood lint`) |
| `mise run test` | Run native tests (`blood test`; integration tests read `assets/`) |
| `mise run wasm` | Build `pkg/wasm` to `web/blood2.wasm` (`wasm32-unknown-unknown --emit cdylib`) and print raw/gzipped sizes |
| `mise run e2e` | Build WASM and run `node web/e2e_wasm_test.mjs` |
| `mise run ci` | Run `check`, `lint`, `test`, and `e2e` |
| `mise run serve` | Build WASM and serve `web/` at `http://127.0.0.1:8080` |
| `mise run dev` | Shortcut for `mise run serve` |
| `mise run clean` | Remove `web/blood2.wasm` |

If invoking `blood` directly outside `mise`, prefix with `export PATH="$HOME/.blood/bin:$PATH"`.

## Code Complexity Rules

- **Hard cap: no source/code file over 1,000 lines.** Split by cohesive responsibility/module before crossing 1,000 lines. Markdown documentation (`*.md`) is excluded from this limit. (Existing `web/host.js` at 1,348 lines predates this rule and should be split when next substantially modified.)
- Keep functions focused and modules decoupled. `pkg/formats` and `pkg/render2d` must remain `caps: []` with zero `unsafe`.
- Prefer integer indices over pointer aliasing and thread state explicitly via `mut` parameters (no mutable globals).
- Follow `blood 0.0.19` constraints:
  - `@overflow(wrap)` on wrapping, crypto, hashing, and fixed-point arithmetic.
  - Explicit numeric conversions (`.to_u8()`, `.to_i32()`, etc.); no `as` casts.
  - `enum` + `match` dispatch instead of function pointers.
  - `//` and `///` comments only in `.blood` files (no `/* */`).

## Comment Rules

**No comments** except:

1. File headers / license notifications.
2. Brief comments explaining *why* an unclear choice or workaround was made (e.g., NBlood binary format quirks such as `walltype` decrypting with `sizeof(sectortype)` = 40, or `blood 0.0.19` compiler workarounds).

Do not add narrating/restating comments, section banner dividers, or obvious docstrings that merely repeat names or types.

## Asset & Bug-Log Hygiene

- Never commit copyrighted *Blood* game assets (`assets`, `*.RFF`, `*.ART`, `*.MAP`, `*.DAT`, `*.INI`, `*.DEM`, `*.SMK`, `*.AR_`) or build outputs (`*.wasm`, `.blood/`, etc.).
- Log confirmed `anomalyco/blood` compiler, ownership, stdlib, or toolchain bugs—with a minimal repro and workaround—in [docs/blood-bugs.md](docs/blood-bugs.md).
