const assert = require('node:assert/strict');
const { harness, byName } = require('./runtime.cjs');
const sample = (h, type, value, roomId = 'schlafzimmer') =>
    h.send('Smart Normalizer', { roomId, type, payload: value });

for (const value of ['unavailable', 'unknown', '', '  ', '20C', null, undefined, NaN, Infinity, -41, 81]) {
    const h = harness();
    sample(h, 'temperature', value);
    assert.equal(h.off().length, 1, `invalid temperature ${String(value)} must stop heat`);
    assert.equal(h.room('schlafzimmer').state.heating, 'off');
}
for (const value of [-1, 101, '', null, '50percent', Infinity]) {
    const h = harness();
    sample(h, 'humidity', value);
    assert.equal(h.off().length, 1, `invalid humidity ${String(value)} must stop heat`);
}
{
    const h = harness({ readings: false });
    sample(h, 'temperature', 10);
    assert.equal(h.off().length, 1, 'missing humidity must not retain heat or fall back to thermostat');
    sample(h, 'humidity', 50);
    assert.equal(h.commands.at(-1).payload.data.hvac_mode, 'heat', 'valid complete observations recover');
}
{
    const h = harness();
    h.advance(900000);
    h.send('Store API', { action: 'CHECK_HEALTH' });
    assert.equal(h.off().length, 0);
    h.advance(1);
    h.send('Store API', { action: 'CHECK_HEALTH' });
    assert.equal(h.off().length, Object.keys(JSON.parse(byName('Config & Init').payload).rooms).length,
        'safety tick must stop stale rooms even if no HA poll responds');
}
{
    const h = harness();
    h.room('schlafzimmer').sensor_max_age_ms = 1000;
    h.advance(1001);
    h.send('Store API', { action: 'CHECK_HEALTH' });
    assert.equal(h.off().length, 1, 'per-room freshness limit is configurable');
}
{
    const h = harness();
    h.room('schlafzimmer').state.heating = 'off';
    h.hold('Heating Controller');
    sample(h, 'temperature', 8);
    sample(h, 'humidity', 'unavailable');
    h.releaseNext();
    assert.equal(h.commands.length, 0, 'queued healthy decision must not heat after invalid observation');
}
{
    const h = harness();
    h.room('schlafzimmer').state.heating = 'off';
    h.hold('Output Dispatcher');
    sample(h, 'temperature', 8);
    h.advance(900001);
    h.releaseNext();
    assert.equal(h.commands.length, 0, 'queued heat decision must expire even without a new observation');
}
{
    const h = harness();
    sample(h, 'manual_setpoint', { state: 'unavailable',
        attributes: { current_temperature: 10, temperature: 30 } }, 'Bad');
    assert.equal(h.off().length, 1, 'unavailable thermostat must invalidate cached attributes');
}
{
    const h = harness();
    sample(h, 'temperature', 0);
    sample(h, 'humidity', 0);
    assert.equal(h.off().length, 0, 'valid zero readings must not be treated as missing');
}
assert.equal(byName('Safety Tick').repeat, '60');
assert(byName('Safety Tick').props.some(p => p.p === 'action' && p.v === 'CHECK_HEALTH'));
console.log('PASS: strict sensor validation, missing/stale readings, recovery, revisions, watchdog and configurable TTL');
