# Reliable Window Shutdown Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Send a real heater-off command after a room window remains open for two minutes.

**Architecture:** Store API owns window state and emits room snapshots to the existing controller. One built-in Trigger node manages independent room deadlines; events and polls use the same Store API action.

**Tech Stack:** Existing Node-RED flow JSON, installed Node.js, dependency-free CommonJS checks.

**Spec:** `docs/superpowers/specs/2026-12-26-window-shutdown-design.md`

## Global Constraints

- Grace period: 120000 ms; repeated open observations never extend it.
- Window observations never overwrite commanded `state.heating`.
- No new dependencies, live Home Assistant calls, deployment, or commits.
- Preserve #1 crash fix and keep unrelated review findings out of scope.

## Review Focus

- Late expiry after close/reopen must not terminate the new grace period.
- Missing temperature/humidity must not prevent window shutdown.
- Reinitialization must cancel old deadlines, including removed rooms.
- Unknown/unavailable window states must not masquerade as closed.
- Polling-only window discovery must use the same path and deadline rules.

---

### Task 1: Shared window state, deadline routing, and regression checks

**Files:**
- Modify: `humidex-heat.json` — Store API, Event Messenger, Smart Normalizer, Heating Controller, and wiring; add `Window Grace` Trigger node.
- Modify: `tests/events.cjs` — retain message-shape/malformed-input coverage and update window action expectations.
- Create: `tests/windows.cjs` — deterministic end-to-end Function-node checks and Trigger-boundary simulation.
- Modify: `README.md` — describe corrected grace flow and offline/manual verification commands.

**Interfaces:**
- Consumes: configured window events (`msg.data.entity_id`, `msg.topic`, string `msg.payload`) and window poll messages (`roomId`, `type: "window"`, string `payload`).
- Produces: `WINDOW_STATE` payload `{roomId, value}`; `WINDOW_TIMEOUT` payload `{roomId, openedAt}`; cached controller snapshots as specified in the design.
- Store API outputs: `[controllerSnapshot, pollBatch, timerControl]`. Smart Normalizer outputs: `[controllerSnapshot, windowStoreAction]`.
- Trigger controls: `topic = roomId`, `delay` in milliseconds, `reset: true` for cancellation; delayed messages retain `WINDOW_TIMEOUT`.
- Store API shared helper: `updateWindow(roomId, value)` returns its three-output result or `null`; both `WINDOW_STATE` and legacy window `EVENT_MESSAGE` delegate here.

- [x] **Step 1: Write failing window regressions**

  Load actual exported Function bodies, stub only context/node/clock and the
  Trigger boundary, and route outputs using exported wires. Use fresh state
  per scenario. Assert observable controller/dispatcher output:

  ```javascript
  // Scenario requirements; implement these assertions against captured output.
  assert.equal(offCommandsAt119999ms.length, 0);
  assert.equal(offCommandsAt120000ms.length, 1);
  assert.equal(offCommand.payload.action, 'climate.set_hvac_mode');
  assert.equal(offCommand.payload.data.hvac_mode, 'off');
  assert.equal(offCommand.payload.data.entity_id, expectedRoom.heater_entity);
  ```

  Add early-close/no-command, repeated-open/original-deadline,
  close/reopen/new-deadline, independent-room, polling-only discovery,
  stale-expiry rejection, missing-readings shutdown, unknown-state retention,
  and INIT cancellation scenarios. Verify window actions preserve
  `state.heating` until a controller result reaches Output Dispatcher.
  Pin Trigger configuration/wiring to its documented separate-stream,
  reset, no-extension, delayed-original-payload and override-delay semantics.

- [x] **Step 2: Run the new check and confirm failure**

  Run `node tests/windows.cjs`. Expect failure because current window
  events only update stored heating and no deadline reaches the controller.

- [x] **Step 3: Implement the shared route**

  In `humidex-heat.json`, add `updateWindow(roomId, value)` to Store API.
  Normalize valid readings, preserve opening time, return immediate cached
  evaluation plus timer start/reset controls, and validate expiry tokens.
  Reset old/new room streams on INIT. Do not forward INIT or unrelated
  store updates into Heating Controller.

  Event Messenger emits `WINDOW_STATE` without touching window timestamps
  or heating. Smart Normalizer forwards window polls on output 2 before
  its comfort-readiness gate. Connect Store API output 1 to Heating
  Controller and output 3 through `Window Grace` back to Store API.
  Make Heating Controller read the shared opening timestamp without
  independently changing it. Keep service generation in Output Dispatcher.

- [x] **Step 4: Update event expectations and document checks**

  Update `tests/events.cjs` for `WINDOW_STATE`, retaining malformed-message
  rejection and existing climate-event assertions. In README document both
  local test commands, deadline semantics, and manual checks: import into a
  test runtime, inspect Trigger configuration, observe off after two minutes,
  confirm early close cancels, reopen restarts, and a second room is unaffected.
  Do not perform live runtime checks without user authorization.

- [x] **Step 5: Run complete local verification**

  Run `node tests/events.cjs`, `node tests/windows.cjs`, and
  `git diff --check`; all must exit 0. Compile every exported Function
  body with `new Function` and check node IDs/wire targets for consistency.
  Inspect the diff against the previous #1 changes; do not overwrite them.
  Explicitly report that Trigger runtime/service execution was not tested.

- [x] **Step 6: Review and hand back #2**

  Review final control paths for early state updates, deadline extension,
  stale messages, accidental INIT delivery, and missing-sensor blocking.
  Stop after #2; leave changes uncommitted for the user.
