const assert = require('node:assert/strict');
const { harness } = require('./runtime.cjs');
const latest = h => h.publications.filter(m => m.topic === 'heating/schlafzimmer/state').at(-1)?.payload;
{
    const h = harness({ service: 'pending' });
    h.send('Smart Normalizer', { roomId: 'schlafzimmer', type: 'temperature', payload: 30 });
    assert.equal(latest(h)?.command_pending, true, 'publish after request actually becomes pending');
    assert.equal(latest(h).active, true);
    assert.equal(latest(h).desired_active, false);
    h.respond(h.commands[0], 'Connection lost');
    assert.match(latest(h).last_error, /Connection lost/, 'failure publishes immediately');
    assert.equal(latest(h).command_pending, false);
    h.advance(30000);
    assert.equal(latest(h).command_pending, true, 'retry publishes new pending state');
    h.respond(h.commands.at(-1));
    assert.equal(latest(h).active, false);
    assert.equal(latest(h).command_pending, false);
    assert.equal(latest(h).last_error, null);
}
{
    const h = harness({ service: 'pending' });
    h.hold('State Publisher');
    h.send('Smart Normalizer', { roomId: 'schlafzimmer', type: 'temperature', payload: 30 });
    h.respond(h.commands[0]);
    h.releaseNext();
    assert.equal(latest(h).active, false, 'queued notification reads latest Store state, not an old snapshot');
    assert.equal(latest(h).command_pending, false);
}
{
    const h = harness({ service: 'pending' });
    h.send('Smart Normalizer', { roomId: 'schlafzimmer', type: 'temperature', payload: 30 });
    h.advance(30000);
    assert.match(latest(h).last_error, /timed out/);
    assert.equal(latest(h).command_pending, false);
}
console.log('PASS: post-mutation MQTT request/error/timeout/success status and queued notifications');
