(function () {
  'use strict';

  const CHANNEL = 'cindy-plugin-gitlane';
  const channel = new BroadcastChannel(CHANNEL);
  const nativeFetch = window.fetch ? window.fetch.bind(window) : null;
  let taskSessionId = '';
  try {
    taskSessionId = new URLSearchParams(window.location.search).get('session') || '';
  } catch {
    /* about:blank or restricted search */
  }

  document.documentElement.setAttribute('data-embed', 'cindy');

  function normalizeLocale(raw) {
    const value = String(raw || '').toLowerCase();
    if (value.indexOf('zh') === 0) return 'zh-CN';
    if (value.indexOf('en') === 0) return 'en';
    return '';
  }

  function setInitialLocale(context) {
    try {
      const stored = localStorage.getItem('gitlane-locale');
      if (stored === 'en' || stored === 'zh-CN') return;
      const locale = normalizeLocale(context && (context.uiLocale || context.locale));
      if (locale) localStorage.setItem('gitlane-locale', locale);
    } catch {
      /* private mode */
    }
  }

  window.__gitlaneBridgeReady = (nativeFetch
    ? nativeFetch('/app-context', { cache: 'no-store' })
    : Promise.reject(new Error('fetch unavailable')))
    .then(function (response) { return response && response.ok ? response.json() : {}; })
    .then(function (payload) { setInitialLocale(payload && payload.context); })
    .catch(function () {});

  function createRequestId() {
    return 'p' + (typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : Date.now().toString(36) + Math.random().toString(36).slice(2));
  }

  function panelRequest(action, payload, options) {
    const opts = options || {};
    return new Promise(function (resolve, reject) {
      const reqId = createRequestId();
      const timeoutMs = opts.timeoutMs || 120000;
      const intervalMs = opts.intervalMs || 300;
      let settled = false;
      let repostTimer = null;
      let timeoutTimer = null;
      let wakeTimer = null;
      let started = false;

      function cleanup() {
        clearInterval(repostTimer);
        clearTimeout(timeoutTimer);
        clearTimeout(wakeTimer);
        channel.removeEventListener('message', onMessage);
      }

      function finish(fn, value) {
        if (settled) return;
        settled = true;
        cleanup();
        fn(value);
      }

      function onMessage(event) {
        const message = event.data;
        if (!message || message.type !== 'panel-response' || message.reqId !== reqId) return;
        if (message.ok) {
          finish(resolve, message.data);
          return;
        }
        const error = new Error(message.message || 'Operation failed');
        error.code = message.code || 'ERROR';
        finish(reject, error);
      }

      function send() {
        if (settled) return;
        const message = Object.assign({ type: 'panel-request', reqId: reqId, action: action }, payload || {});
        if (taskSessionId) message.sessionId = taskSessionId;
        channel.postMessage(message);
      }

      function start() {
        if (started || settled) return;
        started = true;
        repostTimer = setInterval(send, intervalMs);
        send();
      }

      channel.addEventListener('message', onMessage);
      timeoutTimer = setTimeout(function () {
        finish(reject, Object.assign(new Error('The Gitlane plugin did not respond.'), { code: 'TIMEOUT' }));
      }, timeoutMs);

      if (opts.wake === false) {
        start();
      } else {
        wakeTimer = setTimeout(start, 450);
        const wake = nativeFetch
          ? nativeFetch('/wake', { cache: 'no-store' })
          : Promise.reject(new Error('fetch unavailable'));
        wake.then(start, start).finally(function () { clearTimeout(wakeTimer); });
      }
    });
  }

  function jsonResponse(payload, status) {
    return new Response(JSON.stringify(payload), {
      status: status || 200,
      headers: { 'Content-Type': 'application/json' }
    });
  }

  if (nativeFetch) {
    window.fetch = function (input, init) {
      const rawUrl = typeof input === 'string' ? input : input && input.url ? input.url : String(input);
      let url;
      try {
        url = new URL(rawUrl, window.location.href);
      } catch {
        return nativeFetch(input, init);
      }
      if (url.origin !== window.location.origin || url.pathname.indexOf('/api/') !== 0) {
        return nativeFetch(input, init);
      }
      const method = (init && init.method) || (input && input.method) || 'GET';
      let body = null;
      if (init && typeof init.body === 'string' && init.body.trim()) {
        try {
          body = JSON.parse(init.body);
        } catch {
          body = null;
        }
      }
      return panelRequest('api', {
        method: String(method).toUpperCase(),
        path: url.pathname + url.search,
        body: body
      }).then(
        function (data) { return jsonResponse(data, 200); },
        function (error) {
          return jsonResponse({ error: error && error.message ? error.message : 'Request failed' }, 400);
        }
      );
    };
  }

  channel.addEventListener('message', function (event) {
    const message = event.data;
    if (!message) return;
    if (message.type === 'workspace-changed') {
      if (message.sessionId && taskSessionId && message.sessionId !== taskSessionId) return;
      window.location.reload();
    } else if (message.type === 'host-context-changed') {
      const context = message.context || {};
      const locale = normalizeLocale(context.uiLocale || context.locale);
      if (locale) {
        try { localStorage.setItem('gitlane-locale', locale); } catch {}
      }
      window.location.reload();
    }
  });

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.onload = function () { resolve(); };
      script.onerror = function () {
        script.remove();
        reject(new Error('Failed to load ' + src));
      };
      document.head.appendChild(script);
    });
  }

  function loadLocalMonaco() {
    if (window.monaco && window.monaco.editor) {
      return Promise.resolve({ base: '/ui/monaco', monaco: window.monaco });
    }
    return loadScript('/ui/monaco/vs/loader.js').then(function () {
      return new Promise(function (resolve, reject) {
        try {
          if (window.require.reset) window.require.reset();
          window.require.config({ paths: { vs: '/ui/monaco/vs' } });
          window.MonacoEnvironment = {
            getWorkerUrl: function () { return '/ui/monaco-worker.js'; }
          };
          window.require(['vs/editor/editor.main'], function () {
            if (window.monaco && window.monaco.editor) {
              resolve({ base: '/ui/monaco', monaco: window.monaco });
            } else {
              reject(new Error('Monaco editor did not load'));
            }
          }, function (err) {
            reject(err instanceof Error ? err : new Error(String(err || 'Monaco editor failed to load')));
          });
        } catch (err) {
          reject(err);
        }
      });
    });
  }

  let monacoLoaderPromise = null;
  function monacoLoader() {
    if (!monacoLoaderPromise) {
      monacoLoaderPromise = loadLocalMonaco();
      monacoLoaderPromise.catch(function (err) {
        window.__monacoCdnError = err && err.message ? err.message : String(err);
      });
    }
    return monacoLoaderPromise;
  }

  Object.defineProperty(window, '__monacoLoader', {
    configurable: true,
    get: monacoLoader
  });
})();
