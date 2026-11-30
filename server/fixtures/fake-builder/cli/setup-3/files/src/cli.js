const [cmd = 'hello'] = process.argv.slice(2);
if (cmd === 'hello') console.log('Hello!');
else if (cmd === '--help') console.log('Usage: cli hello');
else { console.error(`Unknown command: ${cmd}`); process.exitCode = 1; }
