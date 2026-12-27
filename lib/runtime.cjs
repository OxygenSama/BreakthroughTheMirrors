'use strict';

// Updated code lives in a signed ASAR outside the base directory. Resolve
// libraries from the matching base, never from profile directories.
const path = require('node:path');
const {createRequire} = require('node:module');
const root = path.resolve(__dirname, '..');
const base = process.type === 'browser' && path.basename(root) === 'application.asar'
  ? require('electron').app.getAppPath() : root;
const fromBase = createRequire(path.join(base, 'package.json'));
module.exports = {base, fromBase};
