'use strict';

const test = require('node:test');
const {temporaryProfile, runDesktop} = require('./fixtures/desktop.cjs');

test('offline Windows decoder downmixes and resamples without showing windows, including on failure and cancellation',
  {skip:process.platform !== 'win32'}, t => {
    runDesktop(temporaryProfile(t), 'check-audio.cjs');
  });
