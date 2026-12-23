# `anomalyco/blood` Bug & Friction Log

Running log of confirmed compiler, ownership-checker, stdlib, or toolchain bugs encountered while building `blood-squared`, formatted so each entry can be filed cleanly upstream against [`anomalyco/blood`](https://github.com/anomalyco/blood).

## Environment
- **OS:** `Linux 7.3.10-1-omarchy`
- **Blood toolchain:** `blood 0.0.19 (#5e13f0cd, store vintage #c0ae8ad1)`
- **Target(s):** `linux-x86_64` (native tests), `wasm32-unknown-unknown` (`--emit cdylib`)
- **Clang:** `clang version 23.1.5` (`x86_64-pc-linux-gnu`)
- **Linker:** `/usr/bin/wasm-ld` (`LLD 23.1.5`)

## Entry Template

```markdown
### BUG-XXX: <short descriptive title>
- **Component:** compiler | ownership | codegen | wasm | stdlib | cli | docs
- **Severity:** blocker | bug | diagnostic-gap | docs-mismatch
- **Found in:** `<branch / task / file>`
- **Command:** `<exact command>`
- **Minimal repro:**
  ```blood
  // minimal snippet
  ```
- **Expected:** <what should happen>
- **Actual:** <exact error/output/trap>
- **Workaround:** <what we did to unblock>
- **Status:** logged (not yet filed)
```

---

## Logged Bugs

### BUG-001: `service_wiring` diagnostic hint suggests service name instead of layer name in `provide`
- **Component:** compiler / diagnostics
- **Severity:** diagnostic-gap
- **Found in:** `feat/formats` (`pkg/formats/integration_tests.blood`)
- **Command:** `blood check pkg/formats/`
- **Minimal repro:**
  ```blood
  test "read" {
      provide { std.sys.Fs } {
          let _ = std.sys.Fs.read_regular_bounded("assets/BLOOD.RFF", 1024u64)?
      }
  }
  ```
- **Expected:** Either the `service_wiring` hint recommends a valid layer (`std.sys.SystemFs`), or providing `std.sys.Fs` works / emits a hint explaining service vs. layer.
- **Actual:**
  1. Initial error says: `hint: ... or wire it at a root (main / test) with provide { std.sys.Fs } { ... }`.
  2. Following that hint fails with: `[check] unsupported construct: provide (...)`.
- **Workaround:** Use the layer name `provide { std.sys.SystemFs } { ... }` instead of the service name `std.sys.Fs`.
- **Status:** logged (not yet filed)

### BUG-002: Shift operator `lhs << rhs` / `>>` adopts RHS type instead of preserving LHS type
- **Component:** compiler / typecheck
- **Severity:** bug
- **Found in:** `feat/formats` (`pkg/formats/bitreader.blood:84`, `pkg/formats/map_tests.blood:101`)
- **Command:** `blood check pkg/formats/`
- **Minimal repro:**
  ```blood
  fn sign_extend(s: i32, shift: u32) -> i32 {
      (s << shift) >> shift  // yields u32!
  }
  fn bit_mask(bit_idx: u32) -> u8 {
      1u8 << bit_idx        // yields u32!
  }
  ```
- **Expected:** Bitwise shift preserves the LHS operand's type (`i32` / `u8`).
- **Actual:**
  - `i32 << u32`: `[check] rejected type_mismatch: expected i32, found u32`
  - `u8 << u32`: `[check] rejected type_mismatch: expected u8, found u32`
  The shift expression appears to adopt the RHS type (or coerce LHS to RHS).
- **Workaround:** Cast the shift count to match LHS (`1u8 << bit_idx.to_u8()`), or for sign extension compute `((masked ^ sign_bit) - sign_bit).to_i32()` in `u32` under `@overflow(wrap)`.
- **Status:** logged (not yet filed)

### BUG-003: `mut` slice range indexing (`v.view_of_mut()[a..b]`) produces immutable borrow / `invalid_inout_argument`
- **Component:** compiler / ownership
- **Severity:** diagnostic-gap
- **Found in:** `feat/formats` (`pkg/formats/rff.blood`)
- **Command:** `blood check pkg/formats/`
- **Minimal repro:**
  ```blood
  // Calling a fn taking `mut [u8]`:
  crypt_rff(mut out.view_of_mut()[0u64..crypt_len], 0u16)
  // Or binding `let head = out_mut[0u64..crypt_len]` -> immutable slice (`cannot_mutate_immutable_borrow`)
  ```
- **Expected:** Either mutable sub-slice syntax works directly with `mut`, or diagnostics point to `.slice_mut(start, end)`.
- **Actual:** Fails with `invalid_inout_argument` / `cannot_mutate_immutable_borrow`.
- **Workaround:** Use `out.slice_mut(0u64, crypt_len)`.
- **Status:** logged (not yet filed)
