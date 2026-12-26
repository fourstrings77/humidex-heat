for (const name of ['events', 'windows', 'thermostat', 'safety', 'commands', 'ordering', 'state', 'mqtt']) {
    require(`./${name}.cjs`);
}
console.log('All 8 offline checks passed.');
