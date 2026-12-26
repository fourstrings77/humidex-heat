// Offline boundary simulator, not a Node-RED/HA integration test.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const nodes = JSON.parse(fs.readFileSync(path.join(__dirname, '../humidex-heat.json'), 'utf8'));
const byName = name => nodes.find(n => n.name === name);
const byId = new Map(nodes.map(n => [n.id, n]));
const GRACE = 120000;

function harness({ readings = true, service = 'success', at = new Date(2026, 11, 21, 12) } = {}) {
    let time = Number(at);
    const context = new Map();
    const flow = { get: key => context.get(key), set: (key, value) => context.set(key, value) };
    const commands = [], warnings = [], queued = [], publications = [];
    const timers = new Map(), heldNodes = new Set();
    class Clock extends Date {
        constructor(...args) { super(...(args.length ? args : [time])); }
        static now() { return time; }
    }
    const node = { status() {}, error() {}, warn: message => warnings.push(message) };
    function run(name, msg) {
        return new Function('msg', 'flow', 'node', 'Date', byName(name).func)(msg, flow, node, Clock);
    }
    function route(source, outputs) {
        if (!outputs) return;
        if (!Array.isArray(outputs)) outputs = [outputs];
        outputs.forEach((batch, index) => {
            if (!batch) return;
            for (const msg of Array.isArray(batch) ? batch : [batch]) {
                for (const id of source.wires[index] || []) deliver(id, structuredClone(msg));
            }
        });
    }
    function deliver(id, msg) {
        const target = byId.get(id);
        assert(target, `Missing wire target ${id}`);
        if (heldNodes.has(target.name)) {
            queued.push({ name: target.name, msg: structuredClone(msg) });
            return;
        }
        if (target.type === 'function') route(target, run(target.name, msg));
        else if (target.type === 'mqtt out') publications.push(structuredClone(msg));
        else if (target.name === 'Set HA') {
            if (target.dataType === 'jsonata' && target.data.includes("Obsolete heating command")) {
                // Model the Action node's configured JSONata guard at execution time.
                // No JSONata engine is installed: the real expression remains a live-check item.
                const c = msg.command, r = flow.get('heating_store')?.rooms[c?.roomId], st = r?.state;
                const valid = r && c.heater_entity === r.heater_entity &&
                    c.store_generation === flow.get('heating_generation') && c.id === st.pending_command?.id &&
                    c.uncertainty_epoch === st.uncertainty_epoch &&
                    c.window_revision === (st.window_revision || 0) && c.sensor_revision === (st.sensor_revision || 0);
                const safeHeat = c?.nextState !== 'heat' || (Number.isFinite(c.valid_until) && time <= c.valid_until &&
                    (!st?.window || time - st.window_open_since < GRACE));
                if (!valid || !safeHeat) { respond(msg, 'Obsolete heating command'); return; }
            }
            commands.push(msg);
            if (service === 'success') respond(msg);
            else if (service === 'failure') respond(msg, 'Simulated HA failure');
        } else if (target.name === 'Window Grace' || target.name === 'Command Watchdog') {
            const key = target.name === 'Window Grace' ? msg.topic : `command:${msg.topic}`;
            if (Object.hasOwn(msg, 'reset')) timers.delete(key);
            else if (!timers.has(key)) {
                timers.set(key, { at: time + msg.delay, msg: structuredClone(msg), source: target.name });
            }
        }
    }
    function observation(roomId, type, payload) {
        const key = { temperature: 'temp_sensor', humidity: 'humidity_sensor', window: 'window_sensor', manual_setpoint: 'heater_entity' }[type];
        return { roomId, type, payload, entityId: flow.get('heating_store')?.rooms[roomId]?.[key],
            store_generation: flow.get('heating_generation'), issued_at: time };
    }
    function send(name, msg) {
        // Test injections represent newly-produced observations. Explicit old metadata stays old.
        if (name === 'Smart Normalizer' && !Object.hasOwn(msg, 'store_generation')) {
            msg = { ...observation(msg.roomId, msg.type, msg.payload), ...msg };
        }
        if (name === 'Smart Normalizer' && !Object.hasOwn(msg, 'issued_at')) msg = { ...msg, issued_at: time };
        deliver(byName(name).id, msg);
    }
    function advance(ms) {
        const end = time + ms;
        while (true) {
            const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
            if (!next || next[1].at > end) break;
            const [topic, timer] = next;
            timers.delete(topic);
            time = timer.at;
            route(byName(timer.source), timer.msg);
        }
        time = end;
    }
    function init(config) {
        send('Store API', { action: 'INIT', payload: config });
        for (const room of Object.values(flow.get('heating_store').rooms)) {
            // Fixture: an already-heating room with successfully observed values.
            room.state.heating = 'heat';
            Object.assign(room.state, { heater_available: true, heater_seen_at: time,
                observed_mode: 'heat', observed_setpoint: 30, observation_seq: 1, command_observation_seq: 1 });
            if (readings) Object.assign(room.state, {
                temperature: 10, humidity: 50, thermostat_temperature: 10, manual_setpoint: 30,
                readings_at: { temperature: time, humidity: time, thermostat_temperature: time }
            });
        }
    }
    init(JSON.parse(byName('Config & Init').payload));
    const room = id => flow.get('heating_store').rooms[id];
    function event(id, value) {
        const entityId = room(id).window_sensor;
        send('Event Messenger', { topic: entityId, payload: value, data: { entity_id: entityId } });
    }
    function poll(id, value) {
        send('Smart Normalizer', { roomId: id, type: 'window', payload: value });
    }
    const off = () => commands.filter(m => m.payload.data.hvac_mode === 'off');
    function releaseNext() {
        const { name, msg } = queued.shift();
        heldNodes.delete(name);
        send(name, msg);
        heldNodes.add(name);
    }
    function respond(msg, error) {
        const source = error ? byName('Set HA Errors') : byName('Set HA');
        route(source, error ? { ...structuredClone(msg), error: { message: error } } : structuredClone(msg));
    }
    return { run, send, event, poll, advance, room, init, commands, timers, warnings, off,
        now: () => time, hold: name => heldNodes.add(name), releaseNext, respond, observation, publications };
}
module.exports = { harness, nodes, byName, byId, GRACE };
