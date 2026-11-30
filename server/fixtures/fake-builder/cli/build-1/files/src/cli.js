const [cmd = 'hello', name] = process.argv.slice(2);
if (cmd === 'hello') console.log('Hello!');
else if (cmd === 'greet' && name) console.log(`Hello, ${name}!`);
else if (cmd === '--version') console.log('1.0.0');
else if (cmd === '--help') console.log('Usage: cli hello | greet <name> | --version');
else { console.error(`Unknown command: ${cmd}`); process.exitCode = 1; }
