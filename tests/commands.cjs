const assert = require('node:assert/strict');
const { harness, nodes, byName } = require('./runtime.cjs');
const sample = (h, value) => h.send('Smart Normalizer', { roomId: 'schlafzimmer', type: 'temperature', payload: value });
const observe = (h, state, setpoint = 30) => h.send('Smart Normalizer', {
    roomId: 'schlafzimmer', type: 'manual_setpoint', payload: {
        entity_id: h.room('schlafzimmer').heater_entity, state,
        attributes: { current_temperature: 20, temperature: setpoint }
    }
});
{
    const h = harness({ service: 'pending' });
    sample(h, 30);
    assert.equal(h.off().length, 1);
    assert.equal(h.room('schlafzimmer').state.heating, 'heat', 'request is not acknowledgement');
    assert(h.room('schlafzimmer').state.pending_command);
    h.send('Store API', { action: 'CHECK_HEALTH' });
    assert.equal(h.commands.length, 1, 'same pending request is deduplicated');
    h.respond(h.commands[0]);
    assert.equal(h.room('schlafzimmer').state.heating, 'off');
    assert.equal(h.room('schlafzimmer').state.pending_command, null);
}
{
    const h = harness({ service: 'pending' });
    sample(h, 30);
    h.respond(h.commands[0], 'Connection lost');
    assert.equal(h.room('schlafzimmer').state.heating, 'heat');
    assert.match(h.room('schlafzimmer').state.last_error, /Connection lost/);
    h.advance(29999);
    assert.equal(h.commands.length, 1);
    h.advance(1);
    assert.equal(h.commands.length, 2, 'failure retries without waiting five minutes');
    assert.notEqual(h.commands[0].command.id, h.commands[1].command.id);
    h.respond(h.commands[1]);
    assert.equal(h.room('schlafzimmer').state.heating, 'off');
    assert.equal(h.room('schlafzimmer').state.last_error, null);
}
{
    const h = harness({ service: 'pending' });
    sample(h, 30);
    h.advance(30000);
    assert.match(h.room('schlafzimmer').state.last_error, /timed out/);
    assert.equal(h.room('schlafzimmer').state.heating, 'heat');
    h.advance(30000);
    assert.equal(h.commands.length, 2, 'missing result times out and retries after backoff');
}
{
    const h = harness({ service: 'pending' });
    sample(h, 30); // off request
    const old = h.commands[0];
    sample(h, 8); // safety/desired change must supersede pending off, not assume current heat stays on
    assert.equal(h.commands.length, 2);
    const latest = h.commands[1];
    h.respond(old, 'Late failure');
    assert.equal(h.room('schlafzimmer').state.pending_command.id, latest.command.id);
    h.respond(latest);
    h.respond(old); // late successful off requires corrective heat using current readings
    assert.equal(h.commands.length, 3);
    assert.equal(h.commands[2].payload.data.hvac_mode, 'heat');
    h.respond(h.commands[2]);
    assert.equal(h.room('schlafzimmer').state.heating, 'heat');
}
{
    const h = harness();
    sample(h, 30);
    assert.equal(h.room('schlafzimmer').state.heating, 'off');
    observe(h, 'heat');
    assert.equal(h.off().length, 2, 'fresh physical-mode drift is reconciled even if desired state did not change');
}
{
    const h = harness();
    observe(h, 'heat', 18);
    assert.equal(h.commands.length, 1, 'heat mode at wrong setpoint is reconciled to control setpoint');
    assert.equal(h.commands[0].payload.data.temperature, 30);
}
{
    const h = harness({ service: 'pending' });
    sample(h, 30);
    h.respond(h.commands[0], 'offline');
    sample(h, 8);
    h.advance(30000);
    assert.equal(h.off().length, 1, 'retry never replays off after the current target changes to heat');
    assert.equal(h.room('schlafzimmer').state.desired_heating, 'heat');
    assert.equal(h.room('schlafzimmer').state.heating, 'heat', 'already-confirmed heat needs no redundant command');
}
{
    const h = harness();
    const config = JSON.parse(byName('Config & Init').payload);
    const output = h.run('Store API', { action: 'INIT', payload: config });
    assert.equal(h.room('schlafzimmer').state.heating, 'unknown');
    assert(output[1]?.payload.some(m => m.type === 'manual_setpoint'), 'INIT polls actual heater state immediately');
    h.commands.length = 0;
    sample(h, 30);
    observe(h, 'heat');
    assert(h.off().length >= 1, 'startup must correct an already-heating physical device');
    assert(h.commands.every(m => m.payload.data.hvac_mode === 'off'));
}
{
    const h = harness();
    observe(h, 'unavailable');
    assert.equal(h.off().length, 1, 'lost actuator availability must not keep blind heat');
}
{
    const h = harness({ service: 'pending' });
    h.room('schlafzimmer').state.heating = 'off';
    sample(h, 8);
    h.respond(h.commands[0], 'Connection lost after request');
    sample(h, 'unavailable');
    assert.equal(h.commands.at(-1).payload.data.hvac_mode, 'off',
        'failed heat may have taken effect: safe-off must not trust the older off acknowledgement');
    assert.equal(h.off().length, 1);
}
{
    const h = harness();
    h.room('schlafzimmer').state.heating = 'off';
    const normalized = h.run('Smart Normalizer', h.observation('schlafzimmer', 'temperature', 8));
    const decision = h.run('Heating Controller', h.run('Store API', normalized[1])[0]);
    const request = h.run('Output Dispatcher', decision)[0];
    h.advance(900001);
    h.send('Store API', request);
    assert.equal(h.commands.length, 0, 'heat request expires while queued before Store API');
}
{
    const h = harness({ service: 'pending' });
    h.room('schlafzimmer').command_retry_ms = 1000;
    sample(h, 30);
    h.respond(h.commands[0], 'offline');
    h.advance(1000);
    assert.equal(h.commands.length, 2, 'per-room retry interval is configurable');
}
{
    const h = harness();
    const before = h.room('schlafzimmer').state.toggles;
    const st = h.room('schlafzimmer').state;
    const snapshot = h.run('Store API', { action: 'CHECK_HEALTH' })[0][0].payload;
    h.send('Store API', { action: 'UPDATE_ROOM_STATE', payload: {
        roomId: 'schlafzimmer', store_generation: snapshot.store_generation,
        window_revision: st.window_revision || 0, sensor_revision: st.sensor_revision || 0,
        uncertainty_epoch: st.uncertainty_epoch || 0, decision_valid_until: h.now() + 1000,
        state: { lastReason: 'metadata_only', heating: 'off', last_error: 'spoofed' }
    } });
    assert.equal(h.room('schlafzimmer').state.toggles, before, 'metadata does not count as a heating toggle');
    assert.equal(h.room('schlafzimmer').state.lastReason, 'metadata_only');
    assert.equal(h.room('schlafzimmer').state.heating, 'heat', 'metadata cannot spoof confirmed heating');
    assert.equal(h.room('schlafzimmer').state.last_error, null, 'metadata cannot inject errors');
    h.send('Store API', { action: 'UPDATE_ROOM_STATE', payload: {
        roomId: 'schlafzimmer', store_generation: snapshot.store_generation,
        window_revision: st.window_revision || 0, sensor_revision: st.sensor_revision || 0,
        uncertainty_epoch: st.uncertainty_epoch || 0, decision_valid_until: h.now() - 1,
        state: { lastReason: 'expired' }
    } });
    assert.equal(h.room('schlafzimmer').state.lastReason, 'metadata_only', 'expired decision cannot update metadata');
    h.send('Store API', { action: 'UPDATE_ROOM_STATE', payload: {
        roomId: 'schlafzimmer', state: { target: 29, manual_override_state: { target: 29 } }
    } });
    assert.notEqual(h.room('schlafzimmer').state.target, 29, 'unrevisioned metadata cannot alter target');
    assert.equal(h.room('schlafzimmer').state.manual_override_state, null);
}
assert.equal(byName('Set HA').queue, 'none');
assert.equal(byName('Set HA').dataType, 'jsonata');
assert.equal(byName('Set HA').blockInputOverrides, true);
for (const part of ['$assert(', '$flowContext(', '$lookup(', '$millis()', 'pending_command.id',
    'uncertainty_epoch', 'window_revision', 'sensor_revision', 'valid_until', '120000', 'payload.data']) {
    assert(byName('Set HA').data.includes(part), `execution guard configuration missing ${part}`);
}
assert.deepEqual(byName('Set HA').outputProperties, []);
assert.deepEqual(byName('Set HA Errors').scope, [byName('Set HA').id]);
assert(byName('Set HA').wires[0].includes(byName('Command Result').id));
assert.deepEqual(byName('Command Watchdog').wires, [[byName('Store API').id]]);
assert(byName('Heating State (Manual Override)').entities.entity.includes('climate.zb_thermos_play'));
assert.equal(byName('Heating State (Manual Override)').outputOnlyOnStateChange, false);
for (const n of nodes.filter(n => n.type === 'function')) {
    new Function('msg', 'flow', 'node', n.func);
    assert.equal(n.outputs, n.wires.length);
}
console.log('PASS: service acknowledgement, pending dedup, errors, retries/timeouts, startup/drift, stale results and command wiring');
