for (const name of ['events', 'windows', 'thermostat', 'safety', 'commands', 'ordering', 'state', 'mqtt', 'schedules']) {
    require(`./${name}.cjs`);
}
console.log('All 9 offline checks passed.');
