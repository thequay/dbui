/** Runs the API and the Vite dev server together; Ctrl-C stops both. */
import { spawn } from 'node:child_process';

const children = [];

function start(name, args, color) {
    const child = spawn('npm', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const prefix = `\x1b[${color}m${name}\x1b[0m`;
    for (const stream of [child.stdout, child.stderr]) {
        stream.setEncoding('utf8');
        stream.on('data', (chunk) => {
            for (const line of chunk.split('\n')) {
                if (line.trim()) console.log(`${prefix} ${line}`);
            }
        });
    }
    child.on('exit', (code) => {
        console.log(`${prefix} exited (${code})`);
        stop(code ?? 0);
    });
    children.push(child);
    return child;
}

let stopping = false;
function stop(code) {
    if (stopping) return;
    stopping = true;
    for (const child of children) child.kill('SIGTERM');
    setTimeout(() => process.exit(code), 200);
}

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(0));

start('api', ['run', 'dev', '--workspace', 'server'], '36');
start('web', ['run', 'dev', '--workspace', 'web'], '35');
