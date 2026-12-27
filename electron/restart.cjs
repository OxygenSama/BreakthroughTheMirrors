'use strict';

const {awaitSaveResult} = require('./quit-guard.cjs');

function createRestart({app, getWindow, flush, args, onError, execPath, canRestart = () => true, quit = () => app.quit(), timeoutMs}) {
  let restarting = false;
  return async function restart({validate, forUpdate = false} = {}) {
    if (restarting) return {error:'busy'};
    restarting = true;
    let launched = false;
    try {
      if (!canRestart()) return {error:'busy'};
      if (validate && !validate()) return {error:'unavailable'};
      const window = getWindow();
      if (window && !window.isDestroyed()) {
        const saved = await awaitSaveResult(() => window.webContents.executeJavaScript(
          'window.pojingPrepareRestart ? window.pojingPrepareRestart() : false'), timeoutMs);
        if (!saved) return {error:'busy'};
      } else if (forUpdate) return {error:'unavailable'};
      await flush();
      if (!canRestart()) return {error:'busy'};
      if (validate && !validate()) return {error:'unavailable'};
      app.relaunch({args:args.filter(a => a !== '--autostart'), ...(execPath ? {execPath} : {})});
      launched = true;
      quit();
      return {error:''};
    } catch (error) {
      if (!forUpdate) onError(error);
      return {error:'failed'};
    } finally {
      if (!launched) restarting = false;
    }
  };
}
module.exports = {createRestart};
