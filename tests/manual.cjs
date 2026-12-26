const assert = require('node:assert/strict');
const { harness, byName } = require('./runtime.cjs');
function entity(h, target) {
    return { entity_id: h.room('schlafzimmer').heater_entity, state: 'heat',
        attributes: { current_temperature: 18, temperature: target } };
}
function change(h, previous, target) {
    const e = entity(h, target);
    h.send('Event Messenger', { topic: e.entity_id, payload: e.state,
        data: { entity_id: e.entity_id, old_state: entity(h, previous), new_state: e } });
}
function latestDecision(h) {
    const snapshot = h.run('Store API', { action: 'CHECK_HEALTH' })[0].find(m => m.payload.roomId === 'schlafzimmer');
    return h.run('Heating Controller', snapshot);
}
{
    const h = harness();
    h.send('Smart Normalizer', { roomId: 'schlafzimmer', type: 'manual_setpoint', payload: entity(h, 22), previous_setpoint: 30 });
    assert.equal(h.room('schlafzimmer').state.target, 17, 'startup polling is not a user override');
    change(h, 22, 22);
    assert.equal(h.room('schlafzimmer').state.manual_override, false, 'measurement-only event is not a user change');
}
{
    const h = harness();
    change(h, 30, 22);
    assert.equal(h.room('schlafzimmer').state.target, 22);
    assert.equal(h.room('schlafzimmer').state.manual_override, true);
    const expires = h.room('schlafzimmer').state.manual_override_state.expires_at;
    change(h, 22, 30);
    assert.equal(h.room('schlafzimmer').state.target, 22, 'automation setpoint echo must preserve comfort override');
    assert.equal(h.room('schlafzimmer').state.manual_override_state.expires_at, expires, 'echo does not extend expiry');
    h.send('Store API', { action: 'CLEAR_MANUAL_OVERRIDE', payload: { roomId: 'schlafzimmer' } });
    assert.equal(h.room('schlafzimmer').state.target, 17);
    assert.equal(h.room('schlafzimmer').state.manual_override, false);
    h.send('Store API', { action: 'CHECK_HEALTH' });
    assert.equal(h.room('schlafzimmer').state.manual_override_state, null, 'cleared event cannot recreate override');
}
{
    const h = harness();
    h.room('schlafzimmer').manual_override_ms = 1000;
    change(h, 30, 22);
    const outputs = h.run('Output Dispatcher', latestDecision(h));
    const staleRequest = outputs[0], staleMetadata = outputs[1];
    h.advance(1001);
    h.send('Store API', { action: 'CHECK_HEALTH' });
    assert.equal(h.room('schlafzimmer').state.target, 17);
    assert.equal(h.room('schlafzimmer').state.manual_override_state, null);
    h.send('Store API', staleRequest);
    h.send('Store API', staleMetadata);
    assert.equal(h.room('schlafzimmer').state.manual_override_state, null, 'expired metadata cannot restore override');
    assert.equal(h.room('schlafzimmer').state.target, 17);
}
{
    const h = harness({ at: new Date(2026,11,21,12,59,59) });
    h.room('schlafzimmer').schedules = [
        { days: [1], start: '12:00', end: '13:00', humidex_target: 21, humidex_hysteresis: 1 },
        { days: [1], start: '13:00', end: '14:00', humidex_target: 18, humidex_hysteresis: 1 }
    ];
    change(h, 30, 23);
    h.advance(2000);
    h.send('Store API', { action: 'CHECK_HEALTH' });
    assert.equal(h.room('schlafzimmer').state.target, 18, 'next schedule transition ends override');
    assert.equal(h.room('schlafzimmer').state.manual_override_state, null);
}
{
    const h = harness({ at: new Date(2026,11,20,23,59,59) });
    h.room('schlafzimmer').schedules = [{ days: [0], start: '21:00', end: '02:00', humidex_target: 21, humidex_hysteresis: 1 }];
    change(h, 30, 23);
    h.advance(2000);
    h.send('Store API', { action: 'CHECK_HEALTH' });
    assert.equal(h.room('schlafzimmer').state.target, 23, 'same overnight interval survives midnight');
}
{
    const h = harness();
    const config = JSON.parse(byName('Config & Init').payload);
    config.default_schedules.weekday.humidex_target = 5;
    h.init(config);
    change(h, 30, 22);
    const stale = h.run('Output Dispatcher', latestDecision(h))[0];
    h.send('Store API', { action: 'CLEAR_MANUAL_OVERRIDE', payload: { roomId: 'schlafzimmer' } });
    const count = h.commands.length;
    h.send('Store API', stale);
    assert.equal(h.commands.length, count, 'cleared override invalidates queued target');
    assert.equal(h.room('schlafzimmer').state.target, 5);
}
{
    const h = harness({ at: new Date(2026, 11, 21, 12, 59, 59, 500) });
    h.room('schlafzimmer').schedules = [
        { days: [1], start: '12:00', end: '13:00', humidex_target: 21, humidex_hysteresis: 1 },
        { days: [1], start: '13:00', end: '14:00', humidex_target: 18, humidex_hysteresis: 1 }
    ];
    h.hold('Heating Controller');
    change(h, 30, 23);
    h.advance(1000);
    h.releaseNext();
    h.send('Store API', { action: 'CHECK_HEALTH' });
    assert.equal(h.room('schlafzimmer').state.target, 18, 'override created before boundary ends at boundary');
}
{
    const h = harness();
    h.send('Store API', { action: 'EVENT_MESSAGE', payload: {
        entityId: h.room('schlafzimmer').heater_entity, type: 'manual_setpoint', value: true
    } });
    assert.equal(h.room('schlafzimmer').state.manual_override, false, 'legacy event action cannot fabricate override');
}
console.log('PASS: event-only manual targets, echo persistence, clear/timeout/schedule reset and stale override rejection');
