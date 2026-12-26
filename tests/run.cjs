for (const name of ['events', 'windows', 'thermostat', 'safety', 'commands', 'ordering', 'state', 'mqtt', 'schedules', 'manual']) {
    require(`./${name}.cjs`);
}
console.log('All 10 offline checks passed.');
