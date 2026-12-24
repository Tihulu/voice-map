/** Optional, per-session connection between the Pages mixer and the local studio. */
const http = require("node:http");
const { randomBytes } = require("node:crypto");
const { createReadStream } = require("node:fs");
const { pipeline } = require("node:stream/promises");
const { maxBytes } = require("./hex.cjs");
const pages = "https://tihulu.github.io";
const secret = () => randomBytes(24).toString("base64url");
const allowed = new Set([
  "voices",
  "speaker-count",
  "speaker-files",
  "release-speakers",
  "begin",
  "append",
  "render",
  "read",
  "cancel",
  "close",
  "production",
  "progress",
]);
async function payload(req, limit) {
  const buffers = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Error("That request is too large.");
    buffers.push(chunk);
  }
  return Buffer.concat(buffers);
}
function bridge({ handlers, views, backend, imports, progress, activeRender, hex }) {
  let server, pair, client, launch, browserRender, timer;
  // A tab may close while uploading or reading a result. Only expire work
  // owned by that tab, never an independent render started in Electron.
  async function abandon(id) {
    if (!id || browserRender !== id || activeRender()?.id !== id) return;
    browserRender = null;
    clearTimeout(timer);
    await handlers
      .get("cancel")(id)
      .catch(() => {});
    await handlers
      .get("close")(id)
      .catch(() => {});
  }
  function renew(id) {
    clearTimeout(timer);
    timer = setTimeout(() => void abandon(id), 120000);
    timer.unref();
  }
  const connected = () => client && client.expiry > Date.now();
  // A paired tab can only cancel its own upload or subprocess.
  async function cancelHex(session) {
    const owner = session?.speech;
    if (!owner) return false;
    session.speech = null;
    await hex.cancel(owner);
    return true;
  }
  function stop() {
    clearTimeout(timer);
    void cancelHex(client);
    pair = client = launch = browserRender = null;
    if (server) {
      server.close();
      server.closeAllConnections();
      server = null;
    }
  }
  async function handle(req, res) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    const fail = (status, error) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error }));
    };
    const reply = (value) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ value }));
    };
    const addr = "127.0.0.1:" + req.socket.localPort;
    if (req.headers.host !== addr)
      return fail(403, "Use the local studio address.");
    // The Rust session token stays out of the web mixer. Redeem a one-time navigation
    // ticket only through a top-level document request on this computer.
    if (
      req.method === "GET" &&
      launch &&
      req.url === "/open/" + launch.ticket &&
      launch.expiry > Date.now() &&
      req.headers["sec-fetch-mode"] === "navigate" &&
      req.headers["sec-fetch-dest"] === "document"
    ) {
      const url = launch.url;
      launch = null;
      res.writeHead(302, {
        Location: url,
        "Cross-Origin-Opener-Policy": "same-origin",
      });
      return res.end();
    }
    if (req.headers.origin !== pages)
      return fail(403, "Unknown studio origin.");
    res.setHeader("Access-Control-Allow-Origin", pages);
    res.setHeader("Vary", "Origin");
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Headers": "authorization, content-type",
        "Access-Control-Allow-Methods": "POST",
        "Access-Control-Allow-Private-Network": "true",
        "Access-Control-Max-Age": "300",
      });
      return res.end();
    }
    if (req.method !== "POST") return fail(405, "POST required.");
    if (req.url === "/pair") {
      if (
        !pair ||
        pair.expiry < Date.now() ||
        req.headers.authorization !== "Bearer " + pair.key
      )
        return fail(
          403,
          "This connection code is invalid or expired. Create a new code in Voice Map.",
        );
      pair = null;
      client = { key: secret(), expiry: Date.now() + 8 * 3600000 };
      return reply(client.key);
    }
    if (!connected() || req.headers.authorization !== "Bearer " + client.key)
      return fail(
        403,
        "Local engine disconnected. Pair again in Engine settings.",
      );
    const [, op, id] = req.url.split("/");
    if (op === "disconnect") {
      if (browserRender) await abandon(browserRender);
      await cancelHex(client);
      client = launch = null;
      return reply(true);
    }
    if (hex && req.url === "/hex-status") return reply(await hex.status());
    if (hex && req.url === "/hex-cancel") return reply(await cancelHex(client));
    if (hex && op === "hex-transcribe") {
      if (!id || req.url !== "/hex-transcribe/" + id)
        return fail(400, "Invalid transcription request.");
      if (client.speech) return fail(409, "A transcription is in progress.");
      const session = client;
      const owner = (session.speech = Symbol("Browser transcription"));
      res.once("close", () => {
        if (!res.writableFinished && session.speech === owner)
          void cancelHex(session);
      });
      try {
        const bytes = await payload(req, maxBytes);
        if (
          client !== session ||
          session.speech !== owner ||
          !connected() ||
          res.destroyed
        )
          return fail(409, "Transcription cancelled.");
        return reply(await hex.transcribe(owner, bytes, id));
      } finally {
        if (session.speech === owner) session.speech = null;
      }
    }
    if (op === "speaker") {
      const file = imports.get(id);
      if (!file) return fail(404, "Speaker file expired.");
      res.setHeader("Content-Type", "audio/wav");
      return pipeline(createReadStream(file), res);
    }
    if (!allowed.has(op)) return fail(404, "Unknown studio operation.");
    if (op === "progress") return reply(browserRender ? progress() : "");
    if (op === "append") {
      if (!browserRender || id !== browserRender)
        return fail(409, "Unknown browser render.");
      renew(id);
      await handlers.get(op)(id, await payload(req, 4 * 1024 * 1024));
      return reply(true);
    }
    const args = JSON.parse((await payload(req, 65536)).toString() || "[]");
    if (!Array.isArray(args)) return fail(400, "Invalid studio request.");
    if (op === "production") {
      const [view] = args;
      if (!views.has(view)) return fail(400, "Unknown production tool.");
      const { origin, token } = await backend();
      launch = {
        ticket: secret(),
        expiry: Date.now() + 30000,
        url: origin + "/?view=" + encodeURIComponent(view) + "#" + token,
      };
      return reply("http://" + addr + "/open/" + launch.ticket);
    }
    if (
      ["render", "read", "cancel", "close"].includes(op) &&
      (!browserRender ||
        args[0] !== browserRender ||
        activeRender()?.id !== browserRender)
    )
      return fail(409, "Unknown browser render.");
    if (op === "render") {
      const id = browserRender;
      clearTimeout(timer);
      res.once("close", () => {
        if (!res.writableFinished) void abandon(id);
      });
    }
    const out = await handlers.get(op)(...args);
    if (op === "begin") browserRender = out;
    if (op === "close") {
      clearTimeout(timer);
      browserRender = null;
    }
    if (browserRender && ["begin", "read", "render"].includes(op))
      renew(browserRender);
    if (op === "read") {
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      return res.end(out);
    }
    if (op === "speaker-files")
      return reply(
        out.map((row) => ({ ...row, url: row.url.split("/").at(-1) })),
      );
    reply(out);
  }
  return {
    stop,
    status: () => ({
      connected: !!connected(),
      waiting: !!pair && pair.expiry > Date.now(),
    }),
    async issue() {
      if (activeRender())
        throw Error("Finish the current render before changing connections.");
      stop();
      server = http.createServer((req, res) =>
        handle(req, res).catch((err) => {
          if (res.headersSent) {
            res.destroy();
            return;
          }
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: err.message }));
        }),
      );
      server.requestTimeout = 120000;
      await new Promise((ok, no) => {
        server.once("error", no);
        server.listen(0, "127.0.0.1", ok);
      });
      pair = { key: secret(), expiry: Date.now() + 120000 };
      return server.address().port + "." + pair.key;
    },
  };
}
module.exports = { bridge };
