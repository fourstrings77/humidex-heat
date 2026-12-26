const assert = require('node:assert/strict');
const { harness, nodes, byName } = require('./runtime.cjs');
{
    const h = harness();
    const input = JSON.parse(byName('Config & Init').payload);
    h.run('Store API', { action: 'INIT', payload: input });
    assert.equal(input.rooms.schlafzimmer.state, undefined, 'INIT must not mutate supplied configuration');
}
{
    const h = harness();
    const original = h.room('schlafzimmer');
    const msg = h.observation('schlafzimmer', 'temperature', 30);
    const before = structuredClone(msg);
    const routed = h.run('Smart Normalizer', msg);
    assert.equal(h.room('schlafzimmer').state.temperature, 10, 'normalizer cannot write shared state');
    assert.deepEqual(msg, before);
    assert.equal(routed[1].action, 'OBSERVE_ROOM');
    h.run('Store API', routed[1]);
    assert.equal(h.room('schlafzimmer').state.temperature, 30);
    assert.notEqual(h.room('schlafzimmer'), original);
    assert.equal(original.state.temperature, 10, 'previous snapshots remain unchanged');
}
{
    const h = harness();
    const room = h.room('kinderzimmer');
    const before = structuredClone(room.state);
    h.run('Overshoot Tracker', { payload: { roomId: 'kinderzimmer', changed: true,
        nextState: 'off', currentState: 'heat', reason: 'adaptive_stop_at_21', value: 21, humidex: 21 } });
    assert.deepEqual(h.room('kinderzimmer').state, before, 'learning computes updates without direct shared mutation');
}
{
    const h = harness();
    const st = h.room('schlafzimmer').state;
    const scope = { roomId: 'schlafzimmer', store_generation: h.observation('schlafzimmer', 'temperature', 10).store_generation,
        window_revision: st.window_revision || 0, sensor_revision: st.sensor_revision || 0,
        uncertainty_epoch: st.uncertainty_epoch || 0, learning_revision: st.learning_revision || 0,
        decision_valid_until: h.now() + 900000 };
    h.run('Store API', { action: 'LEARNING_UPDATE', payload: { ...scope, state: { learned_overshoot: 1 } } });
    h.run('Store API', { action: 'LEARNING_UPDATE', payload: { ...scope, state: { learned_overshoot: 2 } } });
    assert.equal(h.room('schlafzimmer').state.learned_overshoot, 1, 'stale learning update cannot apply twice');
}
{
    const h = harness();
    const original = h.room('schlafzimmer');
    original.state.manual_override_state = { target: 25 };
    const rev = original.state.sensor_revision || 0;
    h.run('Store API', { action: 'CLEAR_MANUAL_OVERRIDE', payload: { roomId: 'schlafzimmer' } });
    assert.equal(h.room('schlafzimmer').state.manual_override_state, null);
    assert.equal(h.room('schlafzimmer').state.sensor_revision, rev + 1);
    assert.equal(original.state.manual_override_state.target, 25);
}
for (const n of nodes.filter(n => n.type === 'function' && n.name !== 'Store API')) {
    assert(!n.func.includes('flow.set('), `${n.name} must not write the shared context`);
}
{
    const h = harness();
    const old = h.run('Smart Normalizer', h.observation('schlafzimmer', 'temperature', 8))[1];
    h.advance(1);
    h.send('Smart Normalizer', { roomId: 'schlafzimmer', type: 'temperature', payload: 'unavailable' });
    h.send('Store API', old);
    assert.equal(h.room('schlafzimmer').state.temperature, null, 'older observation cannot overwrite newer invalid input');
    assert.equal(h.room('schlafzimmer').state.heating, 'off');
}
{
    const h = harness();
    const stalePoll = h.observation('schlafzimmer', 'temperature', 10);
    h.advance(1000);
    const readAt = h.now();
    h.send('Smart Normalizer', { roomId: 'schlafzimmer', type: 'temperature', payload: 30 });
    h.send('Smart Normalizer', stalePoll);
    assert.equal(h.room('schlafzimmer').state.temperature, 30, 'delayed poll issued before newer reading loses');
    assert.equal(h.room('schlafzimmer').state.readings_at.temperature, readAt,
        'delayed poll cannot extend observation age');
}
console.log('PASS: Store-only mutations, immutable inputs/snapshots, scoped learning updates and manual-clear revision');
