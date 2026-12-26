const assert = require('node:assert/strict');
const { harness, byName, GRACE } = require('./runtime.cjs');
const sample = (h, value) => h.send('Smart Normalizer', { roomId: 'schlafzimmer', type: 'temperature', payload: value });
const configure = () => JSON.parse(byName('Config & Init').payload);
const enabled = n => !process.env.ORDERING_CASE || Number(process.env.ORDERING_CASE) === n;

// 1. Validation must occur when Set HA processes a message, not only upstream.
if (enabled(1)) {
    const h = harness();
    h.room('schlafzimmer').state.heating = 'off';
    h.hold('Set HA');
    sample(h, 8);
    sample(h, 'unavailable');
    h.releaseNext();
    assert.equal(h.commands.length, 0, 'superseded queued heat must never invoke HA');
    h.releaseNext();
    assert.equal(h.commands.at(-1).payload.data.hvac_mode, 'off');
}
if (enabled(1)) {
    const h = harness();
    h.room('schlafzimmer').state.heating = 'off';
    h.hold('Set HA');
    sample(h, 8);
    const config = configure();
    delete config.rooms.schlafzimmer;
    h.run('Store API', { action: 'INIT', payload: config });
    h.releaseNext();
    assert.equal(h.commands.length, 0, 'removed room invalidates queued execution');
}
if (enabled(1)) {
    const h = harness();
    h.room('schlafzimmer').state.heating = 'off';
    h.hold('Set HA');
    sample(h, 8);
    h.advance(900001);
    h.releaseNext();
    assert(h.commands.every(m => m.payload.data.hvac_mode !== 'heat'), 'execution validates observation expiry');
}

// 2. B executed off, A subsequently executed heat; B's delayed reply is not new proof of off.
if (enabled(2)) {
    const h = harness({ service: 'pending' });
    h.room('schlafzimmer').state.heating = 'off';
    sample(h, 8);
    const a = h.commands[0];
    sample(h, 'unavailable');
    const b = h.commands[1];
    h.respond(a);
    h.respond(b);
    h.send('Store API', { action: 'CHECK_HEALTH' });
    assert(h.commands.length > 2, 'late success requires a new corrective off, not reliance on old pending B');
    const corrective = h.commands.at(-1);
    assert.equal(corrective.payload.data.hvac_mode, 'off');
    assert(corrective.command.id > b.command.id);
    assert.equal(h.room('schlafzimmer').state.heating, 'unknown', 'old B reply cannot erase later uncertainty');
    h.respond(corrective);
    assert.equal(h.room('schlafzimmer').state.heating, 'off');
}

// Old controller decisions and command requests also belong to an uncertainty epoch.
if (enabled(2)) {
    const h = harness({ service: 'pending' });
    sample(h, 30);
    const a = h.commands[0];
    sample(h, 17); // within hysteresis: an old heat decision depends on the old accepted mode
    const b = h.commands[1];
    const snapshot = h.run('Store API', { action: 'CHECK_HEALTH' })[0]
        .find(m => m.payload.roomId === 'schlafzimmer');
    const oldDecision = h.run('Heating Controller', structuredClone(snapshot));
    const oldRequest = h.run('Output Dispatcher', structuredClone(oldDecision))[0];
    h.respond(b);
    h.respond(a);
    const corrective = h.commands.at(-1);
    h.respond(corrective);
    const count = h.commands.length;
    h.send('Output Dispatcher', oldDecision);
    h.send('Store API', oldRequest);
    assert.equal(h.commands.length, count, 'pre-uncertainty decisions and requests cannot restore old hysteresis state');
    assert.equal(h.room('schlafzimmer').state.heating, 'off');
}

// 3. Grace-period decisions expire at the window deadline, independent of sensor TTL.
if (enabled(3)) {
    const h = harness();
    h.event('schlafzimmer', 'on');
    const snapshot = h.run('Store API', { action: 'CHECK_HEALTH' })[0]
        .find(m => m.payload.roomId === 'schlafzimmer');
    const request = h.run('Output Dispatcher', h.run('Heating Controller', snapshot))[0];
    h.advance(GRACE);
    h.send('Store API', request);
    assert.deepEqual(h.commands.map(m => m.payload.data.hvac_mode), ['off'],
        'expired grace request must not produce off→heat→off');
}

// 4. In-flight polls belong to their original configuration and entity.
for (const replaceEntity of enabled(4) ? [false, true] : []) {
    const h = harness();
    const old = h.run('Store API', { action: 'TICK' })[1].payload
        .find(m => m.roomId === 'schlafzimmer' && m.type === 'temperature');
    const config = configure();
    if (replaceEntity) config.rooms.schlafzimmer.temp_sensor = 'sensor.replacement_temperature';
    h.run('Store API', { action: 'INIT', payload: config });
    h.send('Smart Normalizer', { roomId: 'schlafzimmer', type: 'humidity', payload: 50 });
    h.send('Smart Normalizer', { roomId: 'schlafzimmer', type: 'manual_setpoint', payload: {
        entity_id: config.rooms.schlafzimmer.heater_entity, state: 'off',
        attributes: { current_temperature: 10, temperature: 30 }
    } });
    h.send('Smart Normalizer', { ...old, payload: 8 });
    assert.equal(h.room('schlafzimmer').state.temperature, undefined, 'old generation must not refresh temperature');
    assert(h.commands.every(m => m.payload.data.hvac_mode !== 'heat'));
}
if (enabled(4)) {
    const h = harness();
    const old = h.run('Store API', { action: 'TICK' })[1].payload
        .find(m => m.roomId === 'schlafzimmer' && m.type === 'window');
    const config = configure();
    config.rooms.schlafzimmer.window_sensor = 'binary_sensor.replacement_window';
    h.run('Store API', { action: 'INIT', payload: config });
    h.send('Smart Normalizer', { ...old, payload: 'on' });
    assert.notEqual(h.room('schlafzimmer').state.window, true, 'old window poll must not mutate replacement configuration');
}
if (enabled(4)) {
    const h = harness();
    const action = h.run('Event Messenger', {
        topic: h.room('schlafzimmer').window_sensor, payload: 'on',
        data: { entity_id: h.room('schlafzimmer').window_sensor }
    })[0];
    h.run('Store API', { action: 'INIT', payload: configure() });
    h.send('Store API', action);
    assert.notEqual(h.room('schlafzimmer').state.window, true, 'already-normalized old window action must also be rejected');
}
if (enabled(4)) {
    const h = harness();
    const valid = h.observation('schlafzimmer', 'temperature', 8);
    const before = h.room('schlafzimmer').state.sensor_revision;
    assert.equal(h.run('Smart Normalizer', { ...valid, entityId: 'sensor.foreign_temperature' }), null);
    const missingGeneration = { ...valid };
    delete missingGeneration.store_generation;
    assert.equal(h.run('Smart Normalizer', missingGeneration), null);
    assert.equal(h.room('schlafzimmer').state.sensor_revision, before,
        'wrong or unversioned input must not even refresh revision/freshness');
}
console.log('PASS: final execution guard, uncertainty epochs, window grace leases, and in-flight poll generations');
