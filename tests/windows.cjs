const assert = require('node:assert/strict');
const { harness, nodes, byName, byId, GRACE } = require('./runtime.cjs');

// Prove a real off message is produced at the deadline, not at the next poll.
{
    const h = harness();
    h.event('schlafzimmer', 'on');
    assert.equal(h.room('schlafzimmer').state.heating, 'heat');
    h.advance(GRACE - 1);
    assert.equal(h.off().length, 0);
    h.advance(1);
    assert.equal(h.off().length, 1, 'open window must emit an off command at 120000 ms');
    assert.equal(h.off()[0].payload.action, 'climate.set_hvac_mode');
    assert.equal(h.off()[0].payload.data.entity_id, h.room('schlafzimmer').heater_entity);
    assert.equal(h.room('schlafzimmer').state.heating, 'off');
}
{
    const h = harness();
    h.event('schlafzimmer', 'on');
    const openedAt = h.room('schlafzimmer').state.window_open_since;
    h.advance(60000);
    h.event('schlafzimmer', 'on');
    h.poll('schlafzimmer', 'open');
    assert.equal(h.room('schlafzimmer').state.window_open_since, openedAt);
    h.advance(60000);
    assert.equal(h.off().length, 1, 'repeated opens must not extend grace');
}
{
    const h = harness();
    h.event('schlafzimmer', 'on');
    h.advance(60000);
    h.event('schlafzimmer', 'off');
    assert.equal(h.room('schlafzimmer').state.window, false);
    assert.equal(h.room('schlafzimmer').state.window_open_since, null);
    assert.equal(h.timers.size, 0);
    h.advance(GRACE);
    assert.equal(h.off().length, 0, 'early close cancels shutdown');
}
{
    const h = harness();
    h.event('schlafzimmer', 'on');
    const stale = structuredClone(h.timers.get('schlafzimmer').msg);
    h.advance(60000);
    h.event('schlafzimmer', 'off');
    h.event('schlafzimmer', 'on');
    h.advance(60000);
    h.send('Store API', stale);
    assert.equal(h.off().length, 0, 'stale expiry cannot shorten reopened grace');
    h.advance(60000);
    assert.equal(h.off().length, 1);
}
{
    const h = harness();
    h.event('schlafzimmer', 'on');
    h.advance(30000);
    h.event('kinderzimmer', 'on');
    h.advance(90000);
    assert.deepEqual(h.off().map(m => m.payload.data.entity_id), [h.room('schlafzimmer').heater_entity]);
    h.advance(30000);
    assert.equal(h.off().length, 2, 'room deadlines are independent');
}
{
    const h = harness({ readings: false });
    h.poll('Bad', 'on');
    h.advance(GRACE);
    assert.equal(h.off().length, 1, 'poll-only discovery and missing sensors must still shut down');
    assert.equal(h.off()[0].payload.data.entity_id, h.room('Bad').heater_entity);
}
{
    const h = harness();
    h.event('schlafzimmer', 'on');
    h.advance(60000);
    h.event('schlafzimmer', 'unavailable');
    h.poll('schlafzimmer', 'unknown');
    assert.equal(h.room('schlafzimmer').state.window, true);
    assert.equal(h.warnings.length, 2);
    h.advance(60000);
    assert.equal(h.off().length, 1, 'unknown readings must not cancel shutdown');
}
{
    const h = harness();
    h.event('schlafzimmer', 'on');
    h.advance(GRACE);
    h.event('schlafzimmer', 'closed');
    assert.equal(h.commands.at(-1).payload.data.hvac_mode, 'heat',
        'closing reevaluates schedule immediately using cached readings');
}
{
    const h = harness();
    h.event('schlafzimmer', 'on');
    h.event('kinderzimmer', 'on');
    const stale = structuredClone(h.timers.get('kinderzimmer').msg);
    const replacement = JSON.parse(byName('Config & Init').payload);
    delete replacement.rooms.schlafzimmer;
    h.init(replacement);
    assert.equal(h.timers.size, 0, 'INIT resets old and retained room deadlines');
    h.send('Store API', stale);
    h.advance(GRACE);
    assert.equal(h.commands.length, 0, 'INIT and stale expiry cannot emit heater commands');
}
{
    const h = harness();
    const outputs = h.run('Event Messenger', {
        topic: h.room('schlafzimmer').window_sensor, payload: 'on',
        data: { entity_id: h.room('schlafzimmer').window_sensor }
    });
    assert.equal(outputs[0].action, 'WINDOW_STATE');
    assert.equal(h.room('schlafzimmer').state.window_open_since, null);
    const result = h.run('Store API', outputs[0]);
    assert.equal(h.room('schlafzimmer').state.heating, 'heat',
        'window observation must not overwrite heating before controller/dispatcher');
    assert.equal(result[0].payload.windowOpen, true);
    h.send('Store API', { action: 'EVENT_MESSAGE', payload: {
        entityId: h.room('kinderzimmer').window_sensor, type: 'window', value: 'on'
    } });
    assert.notEqual(h.room('kinderzimmer').state.window, true, 'legacy event action is ignored');
}
{
    const h = harness();
    const stale = h.observation('schlafzimmer', 'window', 'off');
    h.event('schlafzimmer', 'on');
    h.advance(GRACE);
    assert.equal(h.off().length, 1);
    const count = h.commands.length;
    h.send('Smart Normalizer', stale);
    h.send('Store API', { action: 'CHECK_HEALTH' });
    assert.equal(h.room('schlafzimmer').state.window, true, 'stale closed poll cannot clear an open window');
    assert.equal(h.commands.length, count, 'stale closed poll cannot re-energize heating');
}
const trigger = byName('Window Grace');
assert.equal(trigger.type, 'trigger');
for (const [key, value] of Object.entries({
    op1type: 'nul', op2type: 'pay', duration: '2', units: 'min',
    extend: false, overrideDelay: true, bytopic: 'topic', topic: 'topic'
})) assert.equal(trigger[key], value, `Trigger setting ${key}`);
assert.deepEqual(trigger.wires, [[byName('Store API').id]]);
assert(byName('Store API').wires[0].includes(byName('Heating Controller').id));
assert(byName('Store API').wires[2].includes(trigger.id));
assert(byName('Smart Normalizer').wires[1].includes(byName('Store API').id));

// Node boundaries may be queued: validating expiry only in Store API is insufficient.
for (const boundary of ['Heating Controller', 'Output Dispatcher']) {
    const h = harness();
    h.event('schlafzimmer', 'on');
    h.hold(boundary);
    h.advance(GRACE);
    h.event('schlafzimmer', 'off');
    h.event('schlafzimmer', 'on');
    h.releaseNext();
    assert.equal(h.off().length, 0, `queued ${boundary} expiry must not terminate reopened grace`);
    assert.equal(h.room('schlafzimmer').state.heating, 'heat');
}
{
    const h = harness();
    h.event('schlafzimmer', 'on');
    h.hold('Output Dispatcher');
    h.advance(GRACE);
    h.init(JSON.parse(byName('Config & Init').payload));
    h.event('schlafzimmer', 'on');
    h.releaseNext();
    assert.equal(h.commands.length, 0, 'INIT invalidates already-emitted decisions before dispatch');
}

{
    const h = harness();
    h.send('Smart Normalizer', { roomId: 'schlafzimmer', type: 'temperature', payload: '30' });
    assert.equal(h.off().length, 1, 'normal sensor evaluations retain valid dispatch generations');
}

assert.equal(byId.size, nodes.length, 'node IDs must be unique');
for (const n of nodes) {
    if (n.type === 'function') {
        new Function('msg', 'flow', 'node', n.func);
        assert.equal(n.outputs, n.wires.length, `${n.name}: outputs/wires mismatch`);
    }
    for (const targets of n.wires || []) for (const id of targets) assert(byId.has(id));
}
console.log('PASS: window deadlines, cancellation/reopen, room isolation, polls, missing sensors, queued/stale/invalid messages, INIT, wiring');
