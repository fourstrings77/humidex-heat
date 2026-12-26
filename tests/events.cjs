const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const nodes = JSON.parse(fs.readFileSync(path.join(__dirname, '../humidex-heat.json'), 'utf8'));
const context = new Map();
const flow = { get: key => context.get(key), set: (key, value) => context.set(key, value) };
const warnings = [];
const node = { status() {}, error() {}, warn: message => warnings.push(message) };
const run = (name, msg) => new Function('msg', 'flow', 'node',
    nodes.find(n => n.name === name).func)(msg, flow, node);
const config = JSON.parse(nodes.find(n => n.name === 'Config & Init').payload);
run('Store API', { action: 'INIT', payload: config });

// Match the message shape configured on both event sources.
for (const name of ['Window State', 'Heating State (Manual Override)']) {
    const outputs = nodes.find(n => n.name === name).outputProperties;
    for (const [property, valueType] of [
        ['payload', 'entityState'], ['data', 'eventData'], ['topic', 'triggerId']
    ]) {
        assert(outputs.some(p => p.property === property && p.valueType === valueType));
    }
}

const room = flow.get('heating_store').rooms.schlafzimmer;
const roomState = () => flow.get('heating_store').rooms.schlafzimmer.state;
function event(entityId, value) {
    return { topic: entityId, payload: value, data: { entity_id: entityId } };
}
function update(msg) {
    const outputs = run('Event Messenger', msg);
    assert.equal(outputs[0].action, 'WINDOW_STATE');
    assert.equal(outputs[0].payload.roomId, 'schlafzimmer');
    run('Store API', outputs[0]);
    return outputs[0].payload;
}

assert.equal(update(event(room.window_sensor, 'on')).value, 'on');
assert(Number.isFinite(roomState().window_open_since));
update(event(room.window_sensor, 'off'));
assert.equal(roomState().window_open_since, null);

// Climate events preserve actual attributes and share poll normalization.
for (const [mode, setpoint] of [['heat', 21], ['off', 5]]) {
    const msg = event(room.heater_entity, mode);
    msg.data.new_state = { entity_id: room.heater_entity, state: mode,
        attributes: { current_temperature: 19, temperature: setpoint } };
    const outputs = run('Event Messenger', msg);
    assert.equal(outputs[0], null);
    assert.equal(outputs[1].type, 'manual_setpoint');
    const observation = run('Smart Normalizer', outputs[1]);
    run('Store API', observation[1]);
    assert.equal(roomState().manual_setpoint, setpoint);
    assert.equal(roomState().thermostat_temperature, 19);
    assert.equal(roomState().observed_mode, mode);
    assert.equal(roomState().heating, 'unknown', 'observation parsing alone must not invent command success');
}

assert.equal(run('Event Messenger', event('climate.unconfigured', 'heat')), null);
for (const malformed of [
    {}, { payload: 'on' }, { topic: room.window_sensor, payload: 'on', data: null },
    { topic: 42, payload: 'on', data: { entity_id: room.window_sensor } },
    { topic: room.window_sensor, payload: 'on', data: {} },
    { topic: room.window_sensor, payload: {}, data: { entity_id: room.window_sensor } }
]) {
    assert.equal(run('Event Messenger', malformed), null);
}
assert.equal(warnings.length, 7);
context.clear();
assert.equal(run('Event Messenger', event(room.window_sensor, 'on')), null);
console.log('PASS: event message parsing, window/climate routing, unknown entities, malformed input, missing store');
