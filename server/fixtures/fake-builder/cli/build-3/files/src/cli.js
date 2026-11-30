import { greeting } from './greet.js';

const [cmd = 'hello', name] = process.argv.slice(2);
if (cmd === 'hello') console.log('Hello!');
else if (cmd === 'hi' && name) console.log(greeting(name));
else if (cmd === '--version') console.log('1.0.0');
else if (cmd === '--help') console.log('Usage: cli hello | hi <name> | --version');
else { console.error(`Unknown command: ${cmd}`); process.exitCode = 1; }
