const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const nodes = JSON.parse(fs.readFileSync(path.join(__dirname, '../humidex-heat.json'), 'utf8'));
const byName = name => nodes.find(n => n.name === name);
const context = new Map();
const flow = { get: key => context.get(key), set: (key, value) => context.set(key, value) };
const node = { status() {}, warn() {}, error() {} };
const run = (name, msg) => new Function('msg', 'flow', 'node', byName(name).func)(msg, flow, node);
run('Store API', { action: 'INIT', payload: JSON.parse(byName('Config & Init').payload) });
const config = flow.get('heating_store');
const polls = run('Store API', { action: 'TICK' })[1];
const dispatched = run('Message Dispatcher', polls).flat();
assert(dispatched.every(m => typeof m.entityId === 'string' && m.entityId.length > 0),
    'absent sensors must never reach HA current-state nodes');
assert.equal(dispatched.filter(m => m.roomId === 'Bad').length, 2);
assert(byName('Poll Manual').outputProperties.some(p => p.property === 'payload' && p.valueType === 'entity'),
    'climate poll must provide the full entity, not its heat/off state');

// Make the schedule unambiguous regardless of local clock.
config.rooms.Bad.schedules = [{ start: '00:00', end: '23:59', days: [0,1,2,3,4,5,6],
    humidex_target: 21, humidex_hysteresis: 1 }];
config.default_schedules.weekday.humidex_target = 21;
config.default_schedules.weekend.humidex_target = 21;
function measure(current, setpoint) {
    const outputs = run('Smart Normalizer', { roomId: 'Bad', type: 'manual_setpoint',
        entityId: config.rooms.Bad.heater_entity, store_generation: flow.get('heating_generation'), payload: {
        entity_id: config.rooms.Bad.heater_entity, state: 'heat',
        attributes: { current_temperature: current, temperature: setpoint }
    } });
    assert(outputs?.[1], 'classic observation must route without external temp/humidity');
    const snapshot = run('Store API', outputs[1])[0];
    return run('Heating Controller', snapshot).payload;
}
let result = measure(18, 30);
assert.equal(result.has_external_sensors, false);
assert.equal(result.value, 18);
assert.equal(result.target, 21, 'control setpoint must not become measured temperature or schedule');
assert.equal(result.nextState, 'heat');
result = measure(24, 30);
assert.equal(result.value, 24);
assert.equal(result.nextState, 'off');
result = measure(21, 30);
assert.equal(result.value, 21);
assert.equal(result.nextState, 'off');

// An external room remains in humidex mode even if it also has thermostat readings.
const room = flow.get('heating_store').rooms.schlafzimmer;
Object.assign(room.state, { temperature: 18, humidity: 50, heating: 'off' });
const external = run('Smart Normalizer', { roomId: 'schlafzimmer', type: 'manual_setpoint',
    entityId: room.heater_entity, store_generation: flow.get('heating_generation'), payload: {
    entity_id: room.heater_entity, state: 'off', attributes: { current_temperature: 35, temperature: 30 }
} });
result = run('Heating Controller', run('Store API', external[1])[0]).payload;
assert.equal(result.has_external_sensors, true);
assert.notEqual(result.value, 35, 'external mode must not use thermostat measurement');
console.log('PASS: thermostat-only measurements, setpoint separation, explicit sensor modes, absent sensor IDs');
