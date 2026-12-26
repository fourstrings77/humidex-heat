const assert = require('node:assert/strict');
const { harness } = require('./runtime.cjs');
function setup() {
    const h = harness();
    h.room('kinderzimmer').learning_window_ms = 1000;
    return h;
}
function feed(h, mode, value, reason = 'adaptive_stop_at_21', extra = {}) {
    const room = h.room('kinderzimmer');
    room.state.heating = mode; // Fixture models confirmed command/physical mode, not a request.
    const st = room.state;
    const msg = { payload: {
        roomId: 'kinderzimmer', store_generation: h.observation('kinderzimmer', 'temperature', 10).store_generation,
        window_revision: st.window_revision || 0, sensor_revision: st.sensor_revision || 0,
        uncertainty_epoch: st.uncertainty_epoch || 0, value, target: 21, reason,
        currentState: mode, nextState: mode, changed: false, has_external_sensors: true,
        valid_until: h.now() + 900000, decision_valid_until: h.now() + 900000, ts: h.now(), ...extra
    } };
    const update = h.run('Overshoot Tracker', msg);
    if (update) h.run('Store API', update);
}
{
    const h = setup();
    feed(h, 'heat', 20);
    feed(h, 'off', 21);
    assert.equal(h.room('kinderzimmer').state.learning.cycle.stop, 21, 'use actual value, not absent humidex field');
    feed(h, 'off', 21.5);
    feed(h, 'off', 21.4);
    assert.equal(h.room('kinderzimmer').state.learned_overshoot, 0, 'do not repeatedly train during collection');
    h.advance(1000);
    const revision = h.room('kinderzimmer').state.sensor_revision || 0;
    feed(h, 'off', 21.2);
    assert.equal(h.room('kinderzimmer').state.learned_overshoot, 0.05);
    assert.equal(h.room('kinderzimmer').state.learning.cycle, null);
    assert.equal(h.room('kinderzimmer').state.sensor_revision, revision + 1,
        'learned threshold change invalidates queued old decisions atomically');
    feed(h, 'off', 22);
    assert.equal(h.room('kinderzimmer').state.learned_overshoot, 0.05, 'same completed cycle cannot train twice');
    feed(h, 'heat', 20);
    feed(h, 'off', 21);
    feed(h, 'off', 21.2);
    feed(h, 'heat', 20);
    assert(Math.abs(h.room('kinderzimmer').state.learned_overshoot - 0.065) < 0.00001);
}
{
    const h = setup();
    feed(h, 'heat', 20);
    feed(h, 'heat', 21, 'adaptive_stop_at_21', { nextState: 'off', changed: true });
    assert.equal(h.room('kinderzimmer').state.learning.cycle, null, 'pending off is not a confirmed stop');
    feed(h, 'off', 21);
    feed(h, 'off', 21.2);
    h.advance(1000);
    feed(h, 'off', 21.1);
    assert.equal(h.room('kinderzimmer').state.learned_overshoot, 0.02, 'small overshoots must not round permanently to zero');
}
for (const reason of ['window_open', 'window_open_grace', 'sensor_unavailable', 'sensor_stale', 'heater_unavailable']) {
    const h = setup();
    feed(h, 'heat', 20);
    feed(h, 'off', 21);
    feed(h, 'off', 22, reason);
    h.advance(1000);
    feed(h, 'off', 22);
    assert.equal(h.room('kinderzimmer').state.learned_overshoot, 0, `${reason} cancels learning cycle`);
}
{
    const h = setup();
    h.room('kinderzimmer').state.learned_overshoot = 0.2;
    feed(h, 'heat', 20);
    feed(h, 'off', 21);
    feed(h, 'off', 25);
    h.advance(1000);
    feed(h, 'off', 24);
    assert.equal(h.room('kinderzimmer').state.learned_overshoot, 0.2, 'overshoot above 3 is ignored as anomalous');
}
{
    const h = setup();
    feed(h, 'off', 21);
    h.advance(1000);
    feed(h, 'off', 22);
    assert.equal(h.room('kinderzimmer').state.learned_overshoot, 0, 'startup-off is not a heating cycle');
}
{
    const h = setup();
    const room = h.room('schlafzimmer');
    room.adaptive_learning = true;
    room.state.learned_overshoot = 2;
    const snapshot = h.run('Store API', { action: 'CHECK_HEALTH' })[0].find(m => m.payload.roomId === 'schlafzimmer');
    const res = h.run('Heating Controller', snapshot).payload;
    assert(res.stop_threshold > res.start_threshold, 'adaptive learning cannot invert/erase the hysteresis band');
    assert(res.stop_threshold - res.start_threshold >= 0.199);
}
{
    const h = harness();
    h.room('kinderzimmer').learning_window_ms = 1000;
    h.room('kinderzimmer').state.heating = 'off';
    const sample = t => {
        h.send('Smart Normalizer', { roomId: 'kinderzimmer', type: 'temperature', payload: t });
        h.send('Smart Normalizer', { roomId: 'kinderzimmer', type: 'humidity', payload: 50 });
    };
    sample(10);
    assert.equal(h.room('kinderzimmer').state.heating, 'heat', 'confirmed heat command');
    h.advance(1000);
    sample(20);
    assert.equal(h.room('kinderzimmer').state.heating, 'off', 'confirmed stop command');
    h.advance(500);
    sample(21);
    h.advance(1000);
    sample(21);
    const learned = h.room('kinderzimmer').state.learned_overshoot;
    assert(learned > 0, 'wired controller/dispatcher/tracker/store learns confirmed stop');
    const next = h.run('Heating Controller', h.run('Store API', { action: 'CHECK_HEALTH' })[0]
        .find(m => m.payload.roomId === 'kinderzimmer')).payload;
    assert(Math.abs(next.stop_threshold - Math.max(16.2, 17 - learned)) < 0.001,
        'learned value lowers the real controller stop threshold');
}
console.log('PASS: confirmed learning cycles, single EMA updates, precision, exclusions/anomalies and bounded adaptive hysteresis');
