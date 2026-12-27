'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createUpdateManager} = require('../lib/update-manager.cjs');
const {createInstaller} = require('../lib/update-installer.cjs');
const {checkRelease, RELEASES_URL} = require('../lib/release-check.cjs');

// Only the main window has access to these operations. Credentials never enter
// the settings store, page URL, application log or a renderer-bound snapshot.
function bindUpdates({ipcMain, powerMonitor, shell, window, origin, directory, vault,
  currentVersion, fetcher, startupDelayMs, updateStore, download, restart, onSaveError = () => {}}) {
  const file = path.join(directory, 'updates.json');
  const credential = path.join(directory, 'release-token.enc');
  let hasToken = fs.existsSync(credential);
  let pendingToken = '', approval = null, disposed = false;
  const snapshot = state => ({...state, hasToken, installation:installer?.state() || null});
  const isLive = () => !disposed && !window.isDestroyed() && !window.webContents.isDestroyed();
  const send = (state, notify) => {
    if (isLive()) window.webContents.send('updates-changed', snapshot(state), notify);
  };
  function readToken() {
    if (pendingToken) return pendingToken;
    if (!hasToken) return '';
    let token;
    try { token = vault.load(credential)?.token; } catch {}
    if (!token) throw Object.assign(Error('请重新授权'), {code: 'access'});
    return token;
  }
  const installer = updateStore && createInstaller({
    store:updateStore, readToken, download,
    onChange() {
      const state = manager.state();
      send(state, false);
      // Authorization is complete before the asset transfer. Do not hold a
      // modal open for the whole download or trust a previous saved token.
      if (approval?.accepted && installer.state().phase === 'downloading') approval.resolve(state);
    },
  });
  const manager = createUpdateManager({
    currentVersion, startupDelayMs,
    prepare:installer?.prepare,
    read() {
      if (!fs.existsSync(file) || fs.statSync(file).size > 32768) return null;
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    },
    write(data) {
      try {
        fs.writeFileSync(file + '.tmp', JSON.stringify(data), 'utf8');
        fs.renameSync(file + '.tmp', file);
      } catch {
        onSaveError();
        throw Error('无法保存更新设置');
      }
    },
    async check(options) {
      const token = readToken();
      const release = await checkRelease({...options, token, fetcher});
      // A bad replacement must never erase a previously working credential.
      if (pendingToken && !disposed && !options.signal.aborted) {
        try {
          vault.save(credential, {token});
          hasToken = true;
          approval.accepted = true;
        } catch { throw Object.assign(Error('无法保存授权'), {code: 'storage'}); }
      }
      return release;
    },
    onChange: send,
  });
  const handles = [];
  function handle(name, action) {
    handles.push(name);
    ipcMain.handle(name, (event, ...args) => {
      const frame = event.senderFrame;
      if (!isLive() || event.sender !== window.webContents || frame !== event.sender.mainFrame ||
          !frame || frame.parent || new URL(frame.url).origin !== origin) throw Error('窗口无权访问更新设置');
      return action(...args);
    });
  }
  handle('updates-status', () => snapshot(manager.state()));
  handle('updates-enable', enabled => snapshot(manager.setEnabled(enabled)));
  handle('updates-check', async () => snapshot(await manager.checkNow()));
  handle('updates-install', async () => snapshot(installer ? await manager.installNow() : manager.state()));
  handle('updates-restart', async () => {
    if (!installer?.canRestart() || !restart) return {error:'unavailable'};
    return restart(() => installer.canRestart());
  });
  handle('updates-open', () => shell.openExternal(manager.state().available?.url || RELEASES_URL));
  handle('updates-access', async value => {
    if (approval || manager.state().checking) return {error:'busy'};
    if (value === null) {
      try { vault.remove(credential); } catch { return {error:'storage'}; }
      hasToken = false;
      send(manager.state(), false);
      return {state:snapshot(manager.state())};
    }
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{20,512}$/.test(value.trim())) return {error:'invalid-token'};
    const status = manager.state();
    if (status.retryAt) return {error:status.error || 'rate-limit'};
    approval = {...Promise.withResolvers(), accepted:false};
    pendingToken = value.trim();
    try {
      const state = await Promise.race([manager.checkNow(), approval.promise]);
      return {state:snapshot(state), error:approval.accepted ? '' : state.error};
    } finally { pendingToken = ''; approval = null; }
  });

  powerMonitor.on('resume', manager.resume);
  window.on?.('focus', manager.resume);
  return {
    start: manager.start,
    stop() {
      disposed = true;
      manager.stop();
      powerMonitor.removeListener('resume', manager.resume);
      window.removeListener?.('focus', manager.resume);
      for (const channel of handles) ipcMain.removeHandler(channel);
    },
  };
}

module.exports = {bindUpdates};
