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

*(None yet — entries will be appended here as Wave 1/Wave 2 progress.)*
