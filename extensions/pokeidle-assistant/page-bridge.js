(function () {
  const sockets = new Set();
  const pending = new Map();
  const observed = new WeakSet();
  let latestPlayer = null;
  let latestCatalog = { balls: [], items: [] };
  const originalSend = WebSocket.prototype.send;
  const originalAddEventListener = WebSocket.prototype.addEventListener;
  const originalOnMessage = Object.getOwnPropertyDescriptor(WebSocket.prototype, "onmessage");

  function mergeInventory(previous, incoming) {
    if (Array.isArray(incoming)) return incoming;
    if (incoming && typeof incoming === "object") {
      return {
        ...(previous && typeof previous === "object" && !Array.isArray(previous) ? previous : {}),
        ...incoming
      };
    }
    return incoming;
  }

  function remember(socket) {
    sockets.add(socket);
    if (!observed.has(socket)) {
      observed.add(socket);
      originalAddEventListener.call(socket, "message", event => {
        if (typeof event.data !== "string") return;
        try {
          const message = JSON.parse(event.data);
          if (message.t === "estado" && message.estado) {
            latestPlayer = {
              ...latestPlayer,
              ...message.estado,
              items: message.estado.items
                ? mergeInventory(latestPlayer?.items, message.estado.items)
                : latestPlayer?.items,
              balls: message.estado.balls
                ? mergeInventory(latestPlayer?.balls, message.estado.balls)
                : latestPlayer?.balls
            };
            latestCatalog = {
              balls: Array.isArray(message.estado.catalogoBolas) ? message.estado.catalogoBolas : latestCatalog.balls,
              items: Array.isArray(message.estado.itensNossos) ? message.estado.itensNossos : latestCatalog.items
            };
          }
          if (message.t === "welcome" && message.estado) latestPlayer = message.estado;
          if (message.t === "welcome") {
            latestCatalog = {
              balls: Array.isArray(message.catalogoBolas) ? message.catalogoBolas : [],
              items: Array.isArray(message.itensNossos) ? message.itensNossos : []
            };
          }
        } catch (_) {
          // Ignore non-JSON protocol frames.
        }
      });
    }
    socket.addEventListener("close", () => sockets.delete(socket), { once: true });
  }

  WebSocket.prototype.send = function (data) {
    remember(this);
    return originalSend.call(this, data);
  };

  WebSocket.prototype.addEventListener = function (type, listener, options) {
    if (type === "message") remember(this);
    return originalAddEventListener.call(this, type, listener, options);
  };

  if (originalOnMessage?.set && originalOnMessage.get) {
    Object.defineProperty(WebSocket.prototype, "onmessage", {
      configurable: originalOnMessage.configurable,
      enumerable: originalOnMessage.enumerable,
      get: originalOnMessage.get,
      set(handler) {
        remember(this);
        originalOnMessage.set.call(this, handler);
      }
    });
  }

  function reply(requestId, result) {
    window.postMessage({
      source: "pokeidle-assistant-page",
      type: "PURCHASE_RESULT",
      requestId,
      ...result
    }, location.origin);
  }

  window.addEventListener("message", event => {
    if (event.source !== window || event.origin !== location.origin) return;
    const data = event.data;
    if (!data || data.source !== "pokeidle-assistant-content" || data.type !== "BUY_ITEM") return;

    const socket = [...sockets].find(candidate => candidate.readyState === WebSocket.OPEN);
    if (!socket) {
      reply(data.requestId, { ok: false, error: "Conexão do jogo indisponível." });
      return;
    }

    const payload = {
      t: "shop.buy",
      kind: data.kind,
      id: data.id,
      qty: data.qty
    };

    try {
      socket.send(JSON.stringify(payload));
      pending.set(data.requestId, Date.now());
      reply(data.requestId, { ok: true, payload });
    } catch (error) {
      reply(data.requestId, { ok: false, error: error.message || "Falha ao enviar compra." });
    }
  });

  window.addEventListener("message", event => {
    if (event.source !== window || event.origin !== location.origin) return;
    const data = event.data;
    if (!data || data.source !== "pokeidle-assistant-content" || data.type !== "GET_PLAYER_STATE") return;
    window.postMessage({
      source: "pokeidle-assistant-page",
      type: "PLAYER_STATE",
      requestId: data.requestId,
      ok: !!latestPlayer,
      player: latestPlayer,
      catalog: latestCatalog
    }, location.origin);
  });
})();
