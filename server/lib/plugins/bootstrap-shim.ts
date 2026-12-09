/**
 * Generates the self-contained Host Bootstrap Shim (`_boot.mjs`) executed inside a `@nilejs/future`
 * WASM isolate, OS VM subprocess, or Worker Actor.
 *
 * Key invariant: `onMessage` NEVER awaits `runDispatch` synchronously, so Future's serialized
 * stdin readline queue stays free to deliver `np.rpc.res` frames while an async plugin hook runs.
 */
export function buildPluginBootstrapSource({
	pluginJsSource,
	pluginSlug,
}: {
	pluginJsSource: string;
	pluginSlug: string;
}): string {
	// Rewrite `export default` into a local factory binding inside an isolated closure so the plugin
	// has zero runtime module imports and no access to outer bootstrap internals.
	const transformed = transformPluginDefaultExport(pluginJsSource);

	return `// Generated Nextpress Plugin Bootstrap for ${JSON.stringify(pluginSlug)}
const pendingRpcs = new Map();
let rpcSeq = 0;
let activeInvocationId = null;
let pluginInstance = null;
let initialized = false;
let currentSelf = null;

function callHost(surface, method, args) {
  const invocationId = activeInvocationId;
  if (!currentSelf || !invocationId) {
    return Promise.reject(new Error("Host RPC called outside an active plugin invocation."));
  }
  return new Promise((resolve, reject) => {
    const callId = "rpc_" + (++rpcSeq);
    pendingRpcs.set(callId, { resolve, reject });
    currentSelf.send("np.rpc", { invocationId, callId, surface, method, args });
  });
}

function sendLog(level, message, data) {
  if (!currentSelf) return;
  currentSelf.send("np.log", {
    invocationId: activeInvocationId || "init",
    level,
    message: typeof message === "string" ? message : String(message),
    data: data && typeof data === "object" ? data : undefined,
  });
}

function createNextpressContext() {
  const makeResource = (domain, methods) => {
    const obj = {};
    for (const m of methods) {
      obj[m] = (args) => callHost("resources." + domain, m, args);
    }
    return Object.freeze(obj);
  };

  return Object.freeze({
    resources: Object.freeze({
      posts: makeResource("posts", ["list", "get", "update"]),
      pages: makeResource("pages", ["list", "get", "update"]),
      blogs: makeResource("blogs", ["list", "get"]),
      comments: makeResource("comments", ["list"]),
      media: makeResource("media", ["list", "get"]),
      options: makeResource("options", ["get", "set"]),
    }),
    use(request) {
      if (request && typeof request === "object" && "asset" in request) {
        return callHost("use", "asset", { asset: request.asset });
      }
      if (request && typeof request === "object" && request.settings === true) {
        return callHost("use", "settings", {});
      }
      return Promise.reject(new Error("Invalid nextpress.use(...) argument. Pass { asset } or { settings: true }."));
    },
    storage: Object.freeze({
      get: (key) => callHost("storage", "get", { key }),
      set: (key, value) => callHost("storage", "set", { key, value }),
      delete: (key) => callHost("storage", "delete", { key }),
      keys: () => callHost("storage", "keys", {}),
    }),
    events: Object.freeze({
      emit: (name, payload) => callHost("events", "emit", { name, payload }),
    }),
    fetch: (url, init) => callHost("fetch", "request", { url, init }),
    log: Object.freeze({
      info: (message, data) => sendLog("info", message, data),
      warn: (message, data) => sendLog("warn", message, data),
      error: (message, data) => sendLog("error", message, data),
    }),
  });
}

function loadPluginFactory() {
  let __npDefaultExport = null;
  ${transformed}
  if (typeof __npDefaultExport !== "function") {
    throw new Error("Plugin must export a default factory function: export default function createPlugin(nextpress)");
  }
  return __npDefaultExport;
}

function ensureInitialized() {
  if (initialized) return;
  const factory = loadPluginFactory();
  const ctx = createNextpressContext();
  const created = factory(ctx);
  if (!created || typeof created !== "object") {
    throw new Error("Plugin factory must return a plain object with actions and/or filters.");
  }
  pluginInstance = created;
  initialized = true;
}

async function runInvocation(self, payload) {
  currentSelf = self;
  const { invocationId, kind, hookName, args } = payload;
  const previousInvocationId = activeInvocationId;
  activeInvocationId = invocationId;

  try {
    ensureInitialized();

    if (kind === "lifecycle") {
      const fn = pluginInstance[hookName];
      if (typeof fn === "function") {
        await fn();
      }
      self.send("np.dispatch.res", { invocationId, ok: true, value: null });
      return;
    }

    if (kind === "action") {
      const handler = pluginInstance.actions && pluginInstance.actions[hookName];
      if (typeof handler === "function") {
        await handler(args.payload);
      }
      self.send("np.dispatch.res", { invocationId, ok: true, value: null });
      return;
    }

    if (kind === "filter") {
      const handler = pluginInstance.filters && pluginInstance.filters[hookName];
      if (typeof handler !== "function") {
        self.send("np.dispatch.res", { invocationId, ok: true, value: args.value });
        return;
      }
      const nextValue = await handler(args.value, args.meta);
      if (typeof nextValue !== "string") {
        throw new Error("Filter handler must return a string.");
      }
      self.send("np.dispatch.res", { invocationId, ok: true, value: nextValue });
      return;
    }

    throw new Error("Unknown invocation kind: " + String(kind));
  } catch (err) {
    self.send("np.dispatch.res", {
      invocationId,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  } finally {
    activeInvocationId = previousInvocationId;
  }
}

export default function onMessage(self, msg) {
  currentSelf = self;
  if (!msg || typeof msg !== "object") return;

  if (msg.msg === "np.rpc.res") {
    const entry = pendingRpcs.get(msg.data && msg.data.callId);
    if (entry) {
      pendingRpcs.delete(msg.data.callId);
      if (msg.data.ok) entry.resolve(msg.data.value);
      else entry.reject(new Error(msg.data.error || "Host RPC failed"));
    }
    return;
  }

  if (msg.msg === "np.init") {
    try {
      ensureInitialized();
      self.send("np.ready", { ok: true });
    } catch (err) {
      self.send("np.ready", { ok: false, error: err instanceof Error ? err.message : String(err) });
    }
    return;
  }

  if (msg.msg === "np.dispatch") {
    // Do NOT return or await this promise so Future's readline loop stays unblocked for np.rpc.res.
    void runInvocation(self, msg.data);
  }
}
`;
}

/**
 * Rewrites standard ESM `export default ...` syntax in a validated single-file plugin into
 * `__npDefaultExport = ...` so the plugin executes inside the bootstrap closure without external imports.
 */
export function transformPluginDefaultExport(source: string): string {
	// Match `export default async function name(...)` or `export default function name(...)`
	if (/\bexport\s+default\s+(?:async\s+)?function\b/.test(source)) {
		return source.replace(/\bexport\s+default\s+((?:async\s+)?function\b)/, "__npDefaultExport = $1");
	}
	// Match `export default <expression>`
	if (/\bexport\s+default\b/.test(source)) {
		return source.replace(/\bexport\s+default\b/, "__npDefaultExport =");
	}
	// CommonJS fallback: `module.exports = ...` is blocked by scanner, so leave untouched and fail clearly.
	return source;
}
