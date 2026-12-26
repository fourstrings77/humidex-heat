for (const name of ['events', 'windows', 'thermostat', 'safety', 'commands', 'ordering']) {
    require(`./${name}.cjs`);
}
console.log('All 6 offline checks passed.');
