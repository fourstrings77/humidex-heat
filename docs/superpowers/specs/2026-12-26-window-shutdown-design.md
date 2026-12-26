# Reliable window shutdown

## Intent and scope

Fix high-priority review finding #2: an open window must cause a real
heater-off command after two minutes, rather than only changing stored
heating state. User approved this behavior and approach in chat.

- Events and polls share one window-state update path.
- Opening starts a per-room 120000 ms grace period. Repeated open readings
  preserve its original deadline.
- Closing cancels that room's deadline and immediately reevaluates its schedule.
  Reopening starts a new grace period.
- Expiry reevaluates the latest room state through Heating Controller and
  Output Dispatcher, even without temperature or humidity readings.
- Window updates never overwrite `state.heating`; the existing dispatcher
  continues to own commanded heating-state updates.
- Room timers are independent. Obsolete expiry messages cannot affect a
  subsequently closed/reopened or reinitialized room.

Non-goals: thermostat-only temperature acquisition, general sensor fail-safe
policy, command acknowledgement/retry, manual overrides, adaptive learning,
overnight schedule fixes, and unrelated state-bookkeeping cleanup.
No live Home Assistant calls, deployment, dependency installation, or commits.

## Approaches

The user approved routing all decisions through the existing controller.
Direct heater-off commands from Event Messenger were rejected because they
duplicate control logic and can disagree with stored heating state.

Implementation choice: extend Store API with shared window actions and use
one built-in Trigger node for per-room deadlines. This keeps window state in
the existing central store. Function-owned timeout handles are a viable
alternative but require custom cancellation/lifecycle bookkeeping.
This implementation detail is the agent's choice, not a separately
user-selected timer mechanism.

No ADR: this is a small, reversible flow-wiring change without migration.

## Flow and message contracts

1. Event Messenger converts window events into
   `{action: "WINDOW_STATE", payload: {roomId, value}}` on its existing
   store output. Existing climate-event behavior remains unchanged.
2. Smart Normalizer forwards window polls using the same action on a new
   second output wired to Store API. Other sensor normalization stays intact.
3. Store API handles window updates, preserves opening time, and emits a
   cached room snapshot to Heating Controller on its first output.
   INIT and unrelated state updates must not reach that controller output.
   The existing second output remains the polling dispatcher output.
4. A new third Store API output controls `Window Grace` (Trigger):
   independent streams keyed by `msg.topic = roomId`, no immediate output,
   one delayed copy of the input payload, no extension by subsequent messages,
   and message-supplied remaining delay in milliseconds.
5. Timer input is
   `{action: "WINDOW_TIMEOUT", topic: roomId, payload: {roomId, openedAt, store_generation}, delay}`.
   Closing sends `{topic: roomId, reset: true}`. Trigger expiry returns to
   Store API. Expiry is ignored unless the room is still open and its
   opening timestamp matches `openedAt`.
6. INIT resets timer streams for both previous and new configured room IDs.
   The legacy EVENT_MESSAGE window action, if retained, delegates to the
   same shared window-update helper rather than maintaining separate logic.

Store API's controller snapshot uses the existing payload contract:
`roomId`, `temperature`, `humidity`, `windowOpen`, `manual_setpoint`,
`config`, `default_schedules`, `window_revision`, and `store_generation`.
The window revision increments on each transition; the store generation
increments on INIT. Normal sensor evaluations carry these fields too;
Heating Controller preserves them in its result. Output Dispatcher rejects
obsolete generations/revisions before commands or state/MQTT/learning updates.
This also invalidates snapshots already queued downstream of Store API.
Window expiry bypasses the normalizer's
temperature/humidity readiness gate. Heating Controller reads the shared
window state/timestamp; it no longer independently starts or clears grace.
Closing reevaluates with available cached readings, not an invented
temperature or an unconditional heat command.

Accept `on`/`open` and `off`/`closed`. Ignore unknown/unavailable window
readings with a warning; do not falsely interpret them as closing a window.
Startup polling can discover an already-open window and start grace from
first observation; downtime cannot be reconstructed.

## Verification

Keep the #1 event regression check, updated for window messages' new contract.
Add dependency-free offline tests loading the actual Function-node bodies,
with a deterministic clock and a minimal timer-boundary simulator. Assert
exported Trigger configuration and wiring separately.

Cover expiry at 120000 ms, no shutdown at 119999 ms, repeated open readings,
early close, close/reopen, stale expiry, two rooms, polling-only discovery,
missing comfort readings, invalid window readings, and INIT timer reset.
Verify a genuine off service message leaves Output Dispatcher, not merely
that stored heating becomes off.

Node-RED and its node-test helper are not installed locally. Offline tests
cannot establish real Trigger runtime behavior or live service execution;
report that limit explicitly and leave a manual runtime checklist in README.
