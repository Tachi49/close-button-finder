// Preview only: emulate the service worker protocol in a normal page.
(() => {
  const listeners = new Set();
  let revision = 1;
  let config = {
    revision,
    globalEnabled: true,
    mode: 'normal',
    hostname: 'preview.local',
    excluded: false,
    manualLevel: 3,
    commentsEnabled: true,
    barrageDensity: 'medium',
    barrageMode: 'burst',
    topDocumentToken: 'preview-document'
  };

  async function dispatch(message) {
    for (const listener of listeners) {
      let response;
      const returned = listener(message, { id: 'preview-extension' }, value => { response = value; });
      if (returned !== undefined || response !== undefined) return response;
    }
    return undefined;
  }

  globalThis.chrome = {
    // Preview only: cannot expose closed roots; real MV3 tests cover that API.
    dom: { openOrClosedShadowRoot: element => element.shadowRoot },
    runtime: {
      id: 'preview-extension',
      getURL: path => new URL(`../${path}`, location.href).href,
      onMessage: { addListener: listener => listeners.add(listener) },
      sendMessage: async message => {
        if (message.type === 'FRAME_READY') { config = { ...config, topDocumentToken: message.documentToken }; return config; }
        if (message.type === 'REQUEST_SET_QUIET') {
          config = { ...config, revision: ++revision, quiet: message.quiet === true };
          await dispatch({ type: 'APPLY_STATE', config });
          return config;
        }
        if (message.type === 'REQUEST_END_HIGHLIGHT') {
          config = { ...config, revision: ++revision, mode: 'normal', excluded: false };
          await dispatch({ type: 'APPLY_STATE', config });
          return config;
        }
        return undefined;
      }
    }
  };

  globalThis.previewApply = async (mode, extra = {}) => {
    config = {
      ...config,
      revision: ++revision,
      globalEnabled: mode !== 'off',
      mode,
      excluded: mode === 'excluded',
      ...extra
    };
    await dispatch({ type: 'APPLY_STATE', config });
    return config;
  };

  globalThis.previewMessage = dispatch;
})();
