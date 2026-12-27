'use strict';

// Always build a synthetic URL from the destination under test.
module.exports = function withCredentials(destination) {
  const url = new URL(destination);
  url.username = 'fixture';
  url.password = 'sample';
  return url.href;
};
