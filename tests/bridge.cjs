const { bridge } = require("../desktop/bridge.cjs");
const assert = require("node:assert/strict");
const http = require("node:http");

async function smoke() {
  let current, received, auth;
  const studio = bridge({
    handlers: new Map(
      Object.entries({
        voices: async () => [{ id: "voice" }],
        begin: async () => {
          current = { id: "owned" };
          return current.id;
        },
        append: async (id, bytes) => {
          received = bytes;
        },
        render: async () => received.length,
        read: async () => received,
        cancel: async () => {},
        close: async () => {
          current = null;
        },
      }),
    ),
    views: new Set(["studio"]),
    backend: async () => ({
      origin: "http://127.0.0.1:8080",
      token: "test-session",
    }),
    imports: new Map(),
    progress: () => "",
    activeRender: () => current,
  });
  const [port, code] = (await studio.issue()).split(".");
  const origin = "https://tihulu.github.io";
  function request(path, data = [], headers = {}, method = "POST") {
    return new Promise((resolve, reject) => {
      const r = http.request(
        {
          hostname: "127.0.0.1",
          port,
          path: "/" + path,
          method,
          headers: {
            Origin: origin,
            Authorization: "Bearer " + auth,
            ...headers,
          },
        },
        (res) => {
          const parts = [];
          res.on("data", (b) => parts.push(b));
          res.on("end", () => {
            const bytes = Buffer.concat(parts);
            resolve({
              status: res.statusCode,
              headers: res.headers,
              bytes,
              value:
                res.headers["content-type"] === "application/json"
                  ? JSON.parse(bytes).value
                  : undefined,
            });
          });
        },
      );
      r.on("error", reject);
      r.end(
        method === "POST"
          ? Buffer.isBuffer(data)
            ? data
            : JSON.stringify(data)
          : undefined,
      );
    });
  }
  try {
    auth = code;
    assert.equal(
      (await request("pair", [], { Origin: "https://example.com" })).status,
      403,
    );
    assert.equal(
      (await request("pair", [], { Host: "example.com" })).status,
      403,
    );
    assert.equal(
      (await request("pair", [], { Authorization: "Bearer invalid" })).status,
      403,
    );
    assert.equal(
      (await request("pair", [], {}, "OPTIONS")).headers[
        "access-control-allow-origin"
      ],
      origin,
    );
    const key = (await request("pair")).value;
    assert.equal((await request("pair")).status, 403);
    assert.equal((await request("voices")).status, 403);
    auth = key;
    assert.equal((await request("voices")).value[0].id, "voice");
    assert.equal((await request("session")).status, 404);
    assert.equal((await request("cancel", ["independent"])).status, 409);
    const id = (await request("begin", [{}])).value;
    const input = Buffer.from("RIFF binary payload\0");
    assert.equal((await request("append/" + id, input)).status, 200);
    assert.equal((await request("render", [id])).value, input.length);
    assert.deepEqual((await request("read", [id, 0])).bytes, input);
    assert.equal((await request("close", [id])).status, 200);
    assert.equal((await request("read", [id, 0])).status, 409);
    assert.equal((await request("production", ["unknown"])).status, 400);
    const url = new URL((await request("production", ["studio"])).value);
    const open = () =>
      request(
        url.pathname.slice(1),
        [],
        { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" },
        "GET",
      );
    assert.equal(
      (await open()).headers.location,
      "http://127.0.0.1:8080/?view=studio#test-session",
    );
    assert.notEqual((await open()).status, 302);
    assert.equal((await request("disconnect")).status, 200);
    assert.equal((await request("voices")).status, 403);
    assert.equal(studio.status().connected, false);
    console.log(
      "PASS · local origin, one-time pairing, scoped binary render, production ticket, revocation",
    );
  } finally {
    studio.stop();
  }
}
smoke().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
