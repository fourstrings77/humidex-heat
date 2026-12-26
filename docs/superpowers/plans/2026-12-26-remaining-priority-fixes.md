# Remaining high-priority heating fixes

Execute inline, without further confirmation, as authorized in chat.
Stay on `fix/window-shutdown`, preserve #1/#2, leave everything uncommitted.
No new dependencies, deployment, or live Home Assistant calls.

## Design and defaults

- #3: poll complete climate entities; use `attributes.current_temperature`
  for thermostat-only measurements and `attributes.temperature` for the
  setpoint. Skip absent entity IDs. External-sensor mode is a room
  configuration choice, not a fallback when readings fail.
- #4: reject malformed, non-finite, and out-of-range readings. Missing,
  invalid, or expired required observations request off, never blind heat.
  Keep Celsius temperature validation at -40..80 and humidity at 0..100.
  Per-room `sensor_max_age_ms` defaults to 900000 ms. This measures age
  since successful HA observation, not physical radio-report freshness.
  A 60-second safety tick reevaluates rooms even when polls fail.
  Observation revisions invalidate queued obsolete healthy decisions.
- #5: distinguish desired state, latest observations, pending command, and
  service-accepted state. Initialize accepted state as unknown; poll on INIT.
  Store API owns command requests, IDs, results, timeout/retry, and counters.
  Set HA output acknowledges service acceptance, not physical valve motion.
  Errors do not mark commands successful. Retry/response timeout defaults
  to 30000 ms (`command_retry_ms` per room), always using current decisions.
  Superseded failures cannot overwrite newer requests; late successful
  commands require reconciliation against current desired state.
  Do not queue stale calls while HA is disconnected (`queue: none`).

Routine/reversible flow changes; no ADR required.
Other review findings (manual-override lifecycle, adaptive learning,
overnight schedules) remain separate unless a boundary fix is needed here.
User authorization replaces further approval gates.

## Tasks (RED → GREEN, sequential)

- [x] #3: add thermostat-only regressions (measurement versus setpoint,
  absent IDs, explicit external mode); implement parsing/poll configuration;
  run all existing checks.
- [x] #4: add invalid/missing/stale/recovery/queued-decision regressions;
  implement strict validation, observation timestamps/revisions, safety tick;
  run all checks, including #2 windows.
- [x] #5: add failure/success/timeout/retry/startup/drift/out-of-order
  regressions; route requests/results through Store API and service Catch;
  update old tests to acknowledge only through simulated service outputs.
  Run all checks and verify exported wiring/configuration.
- [x] Update README, including new defaults, retry/failsafe semantics,
  limits of offline tests, and live verification checklist.
- [x] One fresh-context read-only review of complete working tree;
  fix important findings test-first, rerun suite, leave changes uncommitted.

## Verification

Use installed Node.js and core assertions only. Tests load actual exported
Function bodies and follow exported wires; HA, timers, and current-state
lookups are boundary simulations, not live integrations.
Verify both real off-message production and absence of premature state
confirmation. Check queue boundaries, stale results after INIT/window/data
changes, independent rooms, and recovery without replaying old targets.
Commands: all `tests/*.cjs` executable checks, plus `git diff --check`.
Keep source JSON importable; do not introduce a separate production build.
