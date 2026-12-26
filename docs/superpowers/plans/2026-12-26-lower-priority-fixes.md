# Lower-priority heating fixes

User authorized pushing the current work, then completing remaining findings
step-by-step without confirmation. Baseline `2dbb6c2` was pushed to
`origin/fix/window-shutdown`. Continue inline on that branch, with a tested
commit per logical step and a final push. No deployment, new dependencies,
live HA calls, or claims that the JSONata guard has run locally.

## Order and decisions

1. **State consistency (#9):** Store API becomes the only production context
   writer. Normalize observations through explicit actions; learning returns
   scoped updates. Clone stored/input data before mutation. Metadata must
   not change heating counters or last-change timestamps.
2. **Schedules (#8):** overnight intervals belong to their starting weekday,
   including after midnight and week wrap. End is exclusive. Highest target
   wins overlaps. Keep schedule identity stable across an overnight midnight;
   calculate the next time boundary to expire queued decisions.
3. **Manual overrides (#6):** only actual non-control setpoint changes in
   climate events create an override; polling/startup and measurement-only
   events do not. Retain the requested comfort target when automation writes
   its control setpoint. Override ends at the next schedule transition or
   after `manual_override_ms` (default 7200000 ms), whichever comes first.
   30/5 remain reserved control values; mode-only changes are reconciled by
   the schedule, not treated as comfort overrides. Add explicit clear action.
   Targets use room control units (humidex externally, °C in classic mode).
4. **Learning (#7):** use `value`, not absent `humidex`; detect confirmed
   heat→off transitions, collect peak, update EMA once per completed cycle.
   Exclude windows/failsafes/invalid samples. Default observation window
   `learning_window_ms=1800000`; finalize earlier on confirmed reheating.
   Ignore overshoots above 3. Preserve precision and a nonzero hysteresis band.
5. **MQTT minor:** publish from updated Store state on request/result/error/
   timeout/observation changes, not pre-request snapshots. Expose accepted
   versus desired/pending state and error promptly.

These are reversible internal flow changes; no ADR needed. Existing importable
JSON remains the production artifact; no new build system.

## Task checklist

- [x] #9: failing purity/immutability/counter checks → central Store actions →
  `node tests/run.cjs`, diff check → commit.
- [x] #8: Sunday/Monday and Saturday/Sunday overnight, exclusion boundaries,
  overlaps and queued expiry RED→GREEN → full suite → commit.
- [x] #6: real user change, startup/echo suppression, persistence, timeout,
  schedule reset, explicit clear, stale queued target RED→GREEN → full suite →
  commit.
- [ ] #7: confirmed transitions, small EMA increments, one update per cycle,
  cutoff exclusions, anomalous peaks, hysteresis RED→GREEN → full suite → commit.
- [x] MQTT: request/pending, failure, timeout, success, queued notifications
  RED→GREEN → full suite → commit.
- [ ] Update README, run a fresh read-only review, fix important findings with
  failing regressions, rerun checks, commit fixes/docs and push branch.

## Verification constraints

Use the existing dependency-free tests and boundary simulator. Test actual
exported Function bodies and exported wiring. Keep explicit limitations:
HA cache freshness is not physical radio freshness; fail-off is not frost
protection; live JSONata/Action/Trigger/Catch and valve behavior remain manual
checks. Removing a room does not automatically shut down its former heater.
