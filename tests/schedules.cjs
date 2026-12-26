const assert = require('node:assert/strict');
const { harness, byName } = require('./runtime.cjs');
const interval = (days, start, end, target) => ({ days, start, end, humidex_target: target, humidex_hysteresis: 1 });
function evaluate(at, schedules) {
    const h = harness({ at });
    h.room('schlafzimmer').schedules = schedules;
    const snapshot = h.run('Store API', { action: 'CHECK_HEALTH' })[0].find(m => m.payload.roomId === 'schlafzimmer');
    return h.run('Heating Controller', snapshot).payload;
}
const sundayNight = [interval([0], '21:00', '02:00', 25)];
assert.equal(evaluate(new Date(2026,11,21,1), sundayNight).target, 25, 'Monday 01:00 belongs to Sunday night');
assert.equal(evaluate(new Date(2026,11,21,2), sundayNight).target, 17, 'end is exclusive');
assert.equal(evaluate(new Date(2026,11,20,20,59), sundayNight).target, 18);
assert.equal(evaluate(new Date(2026,11,20,21), sundayNight).target, 25);
const saturdayNight = [interval([6], '21:00', '02:00', 24)];
assert.equal(evaluate(new Date(2026,11,20,1), saturdayNight).target, 24, 'week wrap retains Saturday ownership');
assert.equal(evaluate(new Date(2026,11,19,1), saturdayNight).target, 18, 'future Saturday evening cannot activate early Saturday');
assert.equal(evaluate(new Date(2026,11,20,23), sundayNight).schedule_key,
    evaluate(new Date(2026,11,21,1), sundayNight).schedule_key, 'overnight identity survives midnight');
assert.equal(evaluate(new Date(2026,11,21,1), [...sundayNight, interval([1], '00:30', '01:30', 26)]).target, 26);
assert.equal(evaluate(new Date(2026,11,21,1,30), [...sundayNight, interval([1], '00:30', '01:30', 26)]).target, 25);
assert.equal(evaluate(new Date(2026,11,21,5), [interval([0], '06:00', '06:00', 24)]).target, 24);
assert.equal(evaluate(new Date(2026,11,21,6), [interval([0], '06:00', '06:00', 24)]).target, 17);
{
    const at = new Date(2026,11,20,22,59,59);
    const h = harness({ at });
    const config = JSON.parse(byName('Config & Init').payload);
    config.default_schedules.weekday.humidex_target = 1;
    config.default_schedules.weekend.humidex_target = 1;
    config.rooms.schlafzimmer.schedules = [interval([0], '21:00', '23:00', 22)];
    h.init(config);
    const snapshot = h.run('Store API', { action: 'CHECK_HEALTH' })[0].find(m => m.payload.roomId === 'schlafzimmer');
    const decision = h.run('Heating Controller', snapshot);
    assert.equal(decision.payload.decision_valid_until, new Date(2026,11,20,23).getTime() - 1);
    const request = h.run('Output Dispatcher', decision)[0];
    h.advance(2000);
    h.send('Store API', { action: 'CHECK_HEALTH' });
    const count = h.commands.length;
    h.send('Store API', request);
    assert.equal(h.commands.length, count, 'old schedule decision cannot reheat after its interval ends');
}
console.log('PASS: overnight ownership, week wrap, boundaries/overlaps, stable identity and schedule command leases');
