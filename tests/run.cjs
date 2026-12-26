for (const name of ['events', 'windows', 'thermostat', 'safety', 'commands', 'ordering', 'state', 'mqtt', 'schedules', 'manual', 'learning']) {
    require(`./${name}.cjs`);
}
console.log('All 11 offline checks passed.');
