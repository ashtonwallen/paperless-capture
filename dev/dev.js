// Runs the mock Paperless and the app together for local trials:  node dev/dev.js
'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const root = path.join(__dirname, '..');
const run = (args, env) => spawn(process.execPath, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } });
const mock = run(['dev/mock-paperless.js']);
const app = run(['server.js'], { PAPERLESS_URL: 'http://localhost:8999', PORT: process.env.PORT || '8484' });
const stop = () => { mock.kill(); app.kill(); process.exit(); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
