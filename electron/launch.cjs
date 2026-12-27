const { spawn } = require('node:child_process');
const path = require('node:path');
const executable = require('./prepare-runtime.cjs');
const environment = { ...process.env };
delete environment.ELECTRON_RUN_AS_NODE;
const child = spawn(executable, [path.resolve(__dirname, '..')], {
  env: environment, stdio: 'ignore', detached: true, windowsHide: true,
});
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.unref();
