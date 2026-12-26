# Heating Control System

A sophisticated Node-RED flow for intelligent heating automation in Home Assistant, featuring adaptive learning, Humidex-based comfort control, and multi-room scheduling.

> **Verification status:** offline boundary-simulation checks cover window
> control, thermostat-only measurements, invalid/stale inputs, command
> results/retries, observation ordering, schedules, manual overrides, and the
> wired controller/dispatcher/tracker/store learning chain. They do not run
> Node-RED, real Trigger scheduling, or the `Set HA` JSONata expression; those
> still require the live checks below.

## 🌟 Features

- **Dual Sensor Modes**: Supports both external temperature/humidity sensors (Humidex calculation) and classic thermostat-only operation
- **Adaptive Learning**: Automatically learns temperature overshoot patterns to optimize heating cycles
- **Smart Scheduling**: Per-room time-based schedules with weekday/weekend defaults
- **Window Detection**: Automatic heating shutdown with grace period when windows are opened
- **Manual Override Detection**: Respects manual thermostat adjustments while maintaining automation
- **MQTT State Publishing**: Real-time heating status for external monitoring and dashboards
- **Centralized State Management**: Single Source of Truth architecture for reliable operation

## 📋 Table of Contents

- [Architecture Overview](#architecture-overview)
- [Installation](#installation)
- [Configuration](#configuration)
- [Node Descriptions](#node-descriptions)
- [How It Works](#how-it-works)
- [Contributing](#contributing)
- [License](#license)

## 🏗️ Architecture Overview

This flow follows a **centralized state management** pattern with the Store API node serving as the **Single Source of Truth (SSOT)**. All state changes flow through this central store, ensuring consistency and reliability.

```
┌─────────────────────────────────────────────────────────────┐
│                        Store API (SSOT)                      │
│  - Holds all room configurations and states                  │
│  - Manages lookup tables for entity-to-room mapping         │
│  - Ensures atomic state updates                              │
└─────────────────────────────────────────────────────────────┘
                              ↕
        ┌─────────────────────┼─────────────────────┐
        ↓                     ↓                     ↓
   [Sensors]            [Controller]           [Events]
   - Temp/Humidity      - Heating Logic        - Windows
   - Window State       - Schedule Eval        - Manual Overrides
   - Manual Setpoint    - Adaptive Learning
```

### Key Architectural Principles

1. **Centralized State**: All room data lives in `flow.get('heating_store')`
2. **Action-Based Updates**: State changes use explicit actions (INIT, UPDATE_ROOM_STATE, TICK, etc.)
3. **Entity-Room Lookup**: Fast reverse mapping from sensor entities to room IDs
4. **Immutable Updates**: State objects are cloned before modification
5. **Single Responsibility**: Each node has one clear purpose

## 📦 Installation

### Prerequisites

- Node-RED instance
- Home Assistant with WebSocket API access
- `node-red-contrib-home-assistant-websocket` palette installed
- MQTT broker (optional, for state publishing)

### Steps

1. Import the flow JSON into Node-RED
2. Configure your Home Assistant server in the config node
3. Update the MQTT broker settings (or remove MQTT nodes if not needed)
4. Modify the initial configuration in the "Config & Init" inject node
5. Deploy and monitor the debug output

## ⚙️ Configuration

### Initial Configuration Structure

The system is configured via the "Config & Init" inject node with the following structure:

```javascript
{
  "default_schedules": {
    "weekday": {
      "humidex_target": 17,
      "humidex_hysteresis": 1
    },
    "weekend": {
      "humidex_target": 18,
      "humidex_hysteresis": 1
    }
  },
  "rooms": {
    "room_name": {
      "adaptive_learning": true,
      "schedules": [
        {
          "start": "06:00",
          "end": "08:00",
          "days": [0,1,2,3,4,5,6],  // 0=Sunday, 6=Saturday
          "humidex_target": 21,
          "humidex_hysteresis": 1
        }
      ],
      "heater_entity": "climate.thermostat_id",
      "temp_sensor": "sensor.temperature_id",      // null for classic mode
      "humidity_sensor": "sensor.humidity_id",     // null for classic mode
      "window_sensor": "binary_sensor.window_id"
    }
  }
}
```

### Room Configuration Options

- **adaptive_learning**: Enable/disable learning of temperature overshoot
- **schedules**: Array of time-based temperature targets
- **heater_entity**: Home Assistant climate entity ID
- **temp_sensor**: External temperature sensor (set to `null` for thermostat-only mode)
- **humidity_sensor**: External humidity sensor (set to `null` for thermostat-only mode)
- **window_sensor**: Binary sensor for window contact
- **sensor_max_age_ms**: Maximum age of a successful HA observation
  (default `900000`, 15 minutes; positive numeric milliseconds)
- **command_retry_ms**: Service response timeout and subsequent retry backoff
  (default `30000`, 30 seconds; positive numeric milliseconds)
- **manual_override_ms**: Maximum comfort override duration
  (default `7200000`, two hours; positive numeric milliseconds)
- **learning_window_ms**: Peak-collection window after a confirmed heat→off
  stop (default `1800000`, 30 minutes; positive numeric milliseconds)

Temperature inputs and the 30°C control command assume Celsius. Validate
device units and supported modes/setpoints before use.

## 🔍 Node Descriptions

### 1. Config & Init
**Type**: Inject  
**Purpose**: Initializes the store with room configurations on deploy  
**Output**: Sends configuration to Store API with action "INIT"

### 2. Store API
**Type**: Function  
**Purpose**: Central state management - the Single Source of Truth  
**Actions**:
- `INIT`: Initialize store with configuration
- `UPDATE_ROOM_STATE`: Apply decision-guarded controller metadata
- `WINDOW_STATE`: Process window observations from events or polling
- `WINDOW_TIMEOUT`: Reevaluate a still-open room when its grace timer expires
- `CHECK_HEALTH`: Reevaluate all rooms without waiting for successful polls
- `REQUEST_COMMAND`: Deduplicate and validate a current desired command
- `COMMAND_RESULT`: Process correlated service success/error
- `COMMAND_TIMEOUT`: Treat a missing service result as uncertain failure
- `RETRY_ROOM`: Reevaluate current state after backoff; never replay an old target
- `TICK`: Generate polling requests for all sensors
- `DUMP_STORE`: Debug output of entire store

**Key Features**:
- Maintains `heating_store` in flow context
- Builds `room_by_heater` lookup table for entity-to-room mapping
- Tracks state changes with timestamps
- Atomic state updates

Outputs: controller evaluations, poll batches, window timer controls,
command timer controls, HA service calls, and state-publication notifications.
Store API alone writes flow context; incoming configuration and prior state
snapshots are cloned before updates. Learning uses scoped, revision-checked
updates rather than mutating shared objects.

### 3. Message Dispatcher
**Type**: Function  
**Purpose**: Routes polling messages to appropriate sensor nodes  
**Outputs**: [temperature, humidity, window, manual_setpoint]

### 4. Poll Nodes (Temp/Hum/Window/Manual)
**Type**: api-current-state  
**Purpose**: Query current state from Home Assistant entities  
**Configuration**: Uses `{{entityId}}` template from incoming message

Absent sensor IDs are skipped. `Poll Manual` returns the complete climate
entity: `attributes.current_temperature` is the measured room temperature;
`attributes.temperature` is the thermostat setpoint.

### 5. Smart Normalizer
**Type**: Function  
**Purpose**: Normalizes sensor data and aggregates room state  
**Logic**:
- Forwards window observations to the shared Store API path
- Validates numeric sensor values without accepting partial strings such as `20C`
- Routes readings to Store API for validation and state updates
- Routes incomplete/invalid readings too, allowing an explicit off decision

Window polls go to Store API as `WINDOW_STATE` actions. Climate events and
polls share the same attribute normalization.

### 6. Heating Controller
**Type**: Function  
**Purpose**: Core decision logic for heating control  
**Features**:

#### Sensor Handling
- **Humidex Mode**: Calculates thermal comfort from temp + humidity
- **Classic Mode**: Uses thermostat's internal temperature only
- Mode is selected by room configuration. A broken external sensor never
  silently switches the room to thermostat-only control.
- Missing, non-finite, out-of-range, or expired required readings request off.
  Valid ranges: temperature -40..80°C, humidity 0..100%.
- A fresh, available climate observation is also required before heating.

#### Schedule Evaluation
- Checks current time against room schedules
- Falls back to weekday/weekend defaults
- Supports overnight schedules (e.g., 21:00-02:00)
- Overnight intervals belong to their starting weekday, including after
  midnight and across Saturday/Sunday. Ends are exclusive; highest target
  wins overlaps. `start == end` describes a 24-hour interval.
- Schedule identities remain stable across an overnight midnight. Queued
  heat decisions expire at the next time boundary instead of carrying the
  old target into a later interval.

#### Manual Override Detection
- Only actual setpoint changes in climate events create an override.
  Startup polling and measurement-only attribute events do not.
- Targets strictly between 5 and 30 are accepted; 5/30 are reserved control
  values. Mode-only changes remain schedule-owned.
- The target uses the room's control metric: humidex in external-sensor
  mode, °C in thermostat-only mode.
- Automation may return the TRV display to 30 while retaining the chosen
  comfort target in Store/MQTT. Its own echoes never reset/extend the override.
- Override ends at the next schedule transition or after two hours,
  whichever comes first. The same overnight interval survives midnight.
  Expiry is applied on evaluation (normally within a safety-tick interval);
  queued commands and metadata cannot outlive their decision deadline.
- Clear immediately by sending this message to Store API:

```javascript
{ action: "CLEAR_MANUAL_OVERRIDE", payload: { roomId: "schlafzimmer" } }
```

Window and sensor safety rules still take precedence over manual targets.

#### Window Logic
- Grace period: 2 minutes before shutting off heat
- Store API tracks window open duration for events and polls; polls issued
  before a newer observation cannot overwrite it
- A per-room `Window Grace` Trigger node reevaluates the controller at expiry
- Closing cancels that room's timer and immediately reevaluates its schedule
- Repeated open readings do not extend the original deadline
- Maintains heating during brief openings only while readings remain healthy
- Window shutdown does not require temperature or humidity readings

#### Adaptive Learning
- Only confirmed `heat`→`off` transitions caused by an adaptive/normal stop
  start a learning cycle; window, sensor, and heater safety stops cancel it
- Collects the peak of the actual control value during
  `learning_window_ms` (default 30 minutes), then applies exactly one EMA
  update: `new = (old × 0.9) + (overshoot × 0.1)`
- Ignores anomalous overshoots above 3; rounds to 0.001 to preserve small
  overshoots; changes to the learned threshold invalidate queued decisions
- Learned offset is capped at `min(2, hysteresis - 0.2)`, keeping a
  non-overlapping start/stop band (`start = target - hyst`,
  `stop >= start + 0.2`)
- Requires external temperature/humidity sensors and
  `adaptive_learning: true`; starts as `learned_overshoot: 0`

**Output**:
```javascript
{
  roomId: "room_name",
  heater_entity: "climate.entity",
  value: 19.5,              // Current Humidex or temperature
  target: 21,               // Target temperature
  nextState: "heat|off",
  currentState: "heat|off|unknown",
  changed: true|false,
  reason: "heating_to_21",
  manual_override: false,
  adaptive: true,
  has_external_sensors: true,
  ts: 1234567890
}
```

### 7. Output Dispatcher
**Type**: Function  
**Purpose**: Routes controller output to appropriate handlers  
**Outputs**:
1. **Command Request**: Sends current decision to Store API for reconciliation
2. **Store Update**: Records desired state/metadata, not unacknowledged heating
3. **Learning**: Feeds overshoot tracker
4. **MQTT**: Publishes state for external monitoring

### 8. Overshoot Tracker
**Type**: Function
**Purpose**: Adaptive learning algorithm
**Algorithm**:
1. Verifies decision revisions, data validity, and confirmed store heating mode
2. Starts a cycle on a confirmed `heat`→`off` adaptive/normal stop
3. Tracks the peak actual control value within `learning_window_ms`
4. On window expiry or the next heat start, updates once with
   `new = (old × 0.9) + (overshoot × 0.1)` and clears the cycle
5. Ignores overshoots above 3; cancels cycles on safety stops
6. Sends a scoped `LEARNING_UPDATE` action to Store API

### 9. Set HA
**Type**: api-call-service  
**Purpose**: Executes heating commands on thermostats  
**Actions**:
- `climate.set_temperature`: Heat mode with temp=30°C
- `climate.set_hvac_mode`: Off mode

Success output and scoped Catch errors feed `Command Result` → Store API.
`msg.command` correlation metadata must survive the service node.
Queueing while disconnected is disabled; retries recompute the current
decision. A successful response proves HA service acceptance, not physical
valve movement.

Set HA's configured **JSONata assertion** rechecks pending command ID,
configuration, window/data revisions, uncertainty epoch, and heat expiry
when the Action node processes the message. Input overrides are blocked so
the assertion cannot be replaced by incoming service data. Obsolete queued
calls are cancelled before invocation. Calls already issued to HA cannot
be revoked; late results trigger reconciliation. Older replies cannot clear
an uncertainty epoch that arose after those commands were issued.

Store state separates `desired_heating`, `pending_command`, `heating`,
observed mode/setpoint, and `last_error`. `heating` starts as `unknown`,
then reflects a successful service command or a matching fresh observation.
Failed or timed-out calls do not confirm a new mode; they force reconciliation
because a lost response does not prove that the heater ignored the request.

MQTT `active` reflects this accepted/observed mode (`null` while unknown);
`desired_active`, `command_pending`, and `last_error` expose control intent
and uncertainty rather than claiming the heater is already off.

Store changes notify `State Publisher`, which reads the latest state at
publication time. Requests, results, errors, timeouts, observations, and
metadata changes therefore publish their actual pending/error state rather
than a pre-request snapshot. `state_revision` is monotonic within a room's
configuration lifetime. MQTT remains best-effort, not physical feedback.

### 10. Tick
**Type**: Inject  
**Purpose**: Triggers polling cycle every 5 minutes  
**Interval**: 300 seconds

`Safety Tick` independently reevaluates health every 60 seconds. Observation
age is measured since successful normalization of a HA reading—not since a
physical sensor last transmitted. A frozen numeric value still cached by HA
cannot be detected by this timer alone. Staleness cutoff occurs on the next
evaluation, at most roughly one safety interval after the configured age
while Node-RED is running.

Fail-off prevents blind heating but is **not frost protection**. Retain
independent device-level frost protection and monitor persistent errors.

### 11. Event Nodes (Window State, Heating State)
**Type**: server-state-changed  
**Purpose**: Real-time event handling for immediate response  
**Monitored Events**:
- Window contact changes
- Climate mode and attribute updates for every configured heater

### 12. Event Messenger
**Type**: Function  
**Purpose**: Processes real-time events and updates store  
**Handles**:
- Window open/close forwarded to Store API
- Actual climate entities forwarded to Smart Normalizer (no invented 30/5 setpoints)

## 🔧 How It Works

### Startup Sequence

1. **Initialization**: Config & Init injects configuration → Store API creates initial state
2. **Lookup Table**: Store API builds entity-to-room mapping
3. **First Poll**: INIT immediately requests configured sensors and heater state;
   five-minute ticks continue thereafter. Heating is not assumed off at startup.

### Normal Operation Cycle (Every 5 Minutes)

```
Tick → Store API (TICK) → Message Dispatcher → Poll Nodes
  ↓
Smart Normalizer → Heating Controller → Output Dispatcher → Store API
                                                ↓              ↓
                                       Learning / MQTT       Set HA
                                                               ↓
                                                      Command Result
                                                               ↓
                                                          Store API
```

### Event-Driven Updates

```
Window Event → Event Messenger ───────────────┐
                                            ↓
Window Poll → Smart Normalizer → Store API (WINDOW_STATE)
                                  ↓                   ↓
                          Heating Controller    Window Grace
                                  ↓             (per-room timer)
                          Output Dispatcher           ↓
                                  ↓          Store API (WINDOW_TIMEOUT)
                            HA command                ↓
                                              Heating Controller
```

Store API updates `window` and `window_open_since`, not `heating`.
Only the controller/dispatcher/Store API command path issues heater
commands. Expiry messages for closed/reopened rooms are ignored;
initialization cancels existing timer streams. Evaluations carry window
revisions, observation revisions, expiry times, and store generations so
queued obsolete decisions cannot energize a room after data/window changes
or initialization.
Incoming polls also carry their original configuration generation and entity
ID; stale replies are rejected before updating any reading or window state.
Heat decisions during window grace expire at the grace deadline, even when
their comfort observations would otherwise remain fresh.
Invalid window readings
(`unknown`, `unavailable`, or unrecognized values) are ignored rather
than treated as closed.

If polling first discovers an already-open window, grace starts at that
observation. The flow cannot determine how long it was open before startup.
Normal schedule resumption requires fresh, valid readings. Lost observations
can therefore request off before the window grace period expires.

### Local Checks

Run without connecting to Home Assistant:

```sh
node tests/run.cjs
```

These exercise the exported Function-node code and assert flow wiring.
The checks use a deterministic clock and simulate Trigger/service boundaries;
they do **not** run Node-RED or confirm live service execution. The Action
node's JSONata guard policy is modeled in JavaScript and its configuration
is asserted; **the JSONata expression itself is not executed locally** because
no JSONata engine is installed. It must pass the runtime checks below.

Before deploying, verify in an authorized test Node-RED runtime:

1. `Window Grace` sends nothing immediately, then the original payload after
   two minutes; delay override is enabled, extension is disabled, and
   streams are independent by `msg.topic`.
2. Keep a heated room's window open: observe an off command after two minutes,
   without waiting for the next five-minute poll.
3. Close before expiry: no delayed off command. Reopen: a fresh two-minute grace.
4. Open two rooms at different times: each expires independently; closing
   one does not cancel the other's timer.
5. Confirm an open window still generates an off command without comfort
    readings, and closing reevaluates the schedule with available readings.
6. In thermostat-only mode, change measured temperature independently of
   setpoint; verify measured temperature drives the controller.
7. Test `unavailable`, missing, and expired readings. Expect off intent and
   no blind heat; restore fresh observations and confirm normal recovery.
8. Disconnect HA or reject a service call: `heating` must not falsely confirm
   the request. Check `last_error`, pending timeout/backoff, and retry using
   the **current** room/window decision after reconnection.
9. Verify `Command Watchdog` uses independent `msg.topic` streams, no immediate
   output, original delayed payload, delay override enabled, no extension,
   and a 30-second fallback. Check Set HA success and Catch paths retain
   `msg.command`; verify the targeted heater actually responds.
10. Restart with an already-heating thermostat: confirm immediate polling
    and reconciliation, with no startup assumption that the physical heater
    is off.
11. Verify Set HA's JSONata assertion in the test runtime: a current command
    invokes the correct service; a superseded, reinitialized, removed-room,
    expired-sensor, or expired-window heat command does not invoke HA.
    Its Catch result must contain `Obsolete heating command` and retain
    `msg.command`, allowing cancellation without confirming success.
12. Delay two service replies around a safety-off change: a late heat success
    must cause a newly issued corrective off. An older off acknowledgement
    must not erase that newer uncertainty.
13. In an external-sensor room with `adaptive_learning: true`, verify one EMA
    update per completed heat→off cycle, no training on window/sensor stops,
    and a start/stop band that stays non-overlapping at high learned overshoot.
14. Confirm an actual user setpoint change survives a 30°C automation echo and
    ends at the next schedule transition or after `manual_override_ms`;
    startup polls and measurement-only events must not create an override.

Removing or retargeting a room does not automatically shut down its old
heater. Explicitly manage the old device before changing ownership/configuration.

### Humidex Calculation

When external sensors are available, the system calculates thermal comfort using the Humidex formula:

```javascript
dewPoint = temp - ((100 - humidity) / 5)
e = 6.112 × 10^((7.5 × dewPoint) / (237.7 + dewPoint))
humidex = temp + 0.5555 × (e - 10)
```

This provides a more accurate measure of perceived temperature than simple thermostats.

### Adaptive Learning Example

```
Target humidex: 21, Hysteresis: 1, learning_window_ms: 1800000

Cycle 1 (classic stop before learning takes effect):
- Heat stops at 22.0
- Peak during the collection window: 23.5
- Overshoot: 1.5
- Learned offset: 0.15 (1.5 × 0.1)

Cycle 2:
- Start threshold: 20.0, stop threshold: 20.85 (21 - 0.15)
- Peak during the collection window: 22.0
- Overshoot: 1.15
- Learned offset: 0.25 ((0.15 × 0.9) + (1.15 × 0.1))

Learned offset stays at or below `min(2, hysteresis - 0.2)`, so the stop
threshold never drops into or below the start threshold.
```

## 🤝 Contributing

We welcome contributions! This project follows a strict architectural pattern that should be preserved:

### Architectural Guidelines for Contributors

1. **Respect the SSOT**: All state changes MUST go through the Store API node
2. **Use Action-Based Updates**: Define clear action types for state modifications
3. **Maintain Immutability**: Clone state objects before modifying
4. **Single Responsibility**: Each node should have one clear purpose
5. **Avoid Direct State Access**: Use the lookup table for entity-to-room mapping

### Contribution Areas

We're particularly interested in:

- 🐛 **Bug Fixes**: Found an edge case? Submit a fix!
- 📊 **Enhanced Learning**: Better algorithms for adaptive behavior
- 🎨 **Dashboard Integrations**: Pre-built Lovelace cards or Grafana dashboards
- 🌍 **Internationalization**: Multi-language support
- 📱 **Notifications**: Integration with notification services
- 🔋 **Energy Tracking**: Cost calculation and energy usage statistics
- 🏠 **Multi-Zone Optimization**: Smart zone coordination
- 📖 **Documentation**: Clarifications, examples, troubleshooting guides

### How to Contribute

1. Fork the repository
2. Create a feature branch (`git checkout -b feature/amazing-feature`)
3. Follow the architectural guidelines above
4. Test your changes thoroughly
5. Commit with clear messages (`git commit -m 'Add amazing feature'`)
6. Push to your branch (`git push origin feature/amazing-feature`)
7. Open a Pull Request with:
   - Clear description of changes
   - Explanation of how it preserves the SSOT pattern
   - Test results or screenshots

### Code Style

- Use clear, descriptive variable names
- Comment complex logic
- Keep functions focused and concise
- Follow existing formatting patterns

## 🐛 Troubleshooting

### Common Issues

**Heating doesn't respond**
- Check Store API status indicator (should be green)
- Use "Dump" inject to verify store contents
- Verify entity IDs match Home Assistant

**Temperature oscillates**
- Increase `humidex_hysteresis` value
- Check if adaptive learning needs more cycles
- Verify sensor placement (away from heat sources)

**Manual overrides ignored**
- Check if deviation is > hysteresis + 0.5
- Verify thermostat reports temperature changes
- Review Event Messenger debug output

**Window grace period too short/long**
- Keep `WINDOW_GRACE_MS` in Store API and Heating Controller consistent
  (default: 120000ms = 2 minutes). Store API supplies the remaining delay to
  `Window Grace`; its two-minute editor setting is a fallback.

## 📄 License

This project is open source and available for personal and commercial use. Please attribute the original authors when sharing or modifying.

---

**Built with ❤️ for the Home Assistant community**

*Star this repo if you find it useful! Pull requests welcome!*

