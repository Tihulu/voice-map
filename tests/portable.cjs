// Exercise both trust boundaries without installing Electron or opening a port.
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { runInNewContext } = require("node:vm");
const root = path.join(__dirname, "../desktop");
const source = f => readFileSync(path.join(root, f), "utf8");

async function check(portable) {
  const handlers = new Map(), exposed = {}, received = [];
  let preferences, mixer;
  const electron = {
    app: Object.assign(new EventEmitter(), {
      setName: () => {}, getPath: () => root, requestSingleInstanceLock: () => true,
      whenReady: () => Promise.resolve(),
    }),
    ipcMain: Object.assign(new EventEmitter(), {
      handle: (name, fn) => handlers.set(name, fn),
    }),
    BrowserWindow: class extends EventEmitter {
      constructor({webPreferences}) {
        super();
        mixer = this;
        preferences = webPreferences;
        this.webContents = Object.assign(new EventEmitter(), {
          mainFrame: {url:"studio://local/"},
          setWindowOpenHandler() {}, setBackgroundThrottling() {},
        });
      }
      async loadURL(url) { assert.equal(url, "studio://local/"); }
    },
    protocol: {registerSchemesAsPrivileged() {}, handle() {}},
    Menu: {setApplicationMenu() {}},
    session: {defaultSession: {setPermissionRequestHandler() {}}},
    contextBridge: {exposeInMainWorld(name, api) { exposed[name] = api; }},
    ipcRenderer: Object.assign(new EventEmitter(), {
      invoke(name, ...args) {
        received.push(name);
        return handlers.get(name)({sender:mixer.webContents, senderFrame:mixer.webContents.mainFrame}, ...args);
      },
    }),
  };
  const loader = key => {
    if (key === "electron") return electron;
    if (key === "./package.json") return portable ? {edition:"portable"} : {};
    if (key === "./storage.cjs") return {createStorage: () => ({
      storageInfo: () => ({models:null, exports:null}), pickStorage: kind => kind,
    })};
    if (key.startsWith("node:")) return require(key);
    if (!portable && key === "./hex.cjs") return {createHexHelper: () => ({})};
    if (!portable && key === "./bridge.cjs") return {bridge: () => ({})};
    throw Error("Unexpected native dependency: " + key);
  };
  runInNewContext(source("main.cjs"), {require: loader, process, __dirname:root, console});
  await new Promise(resolve => setImmediate(resolve));
  assert(preferences.sandbox && preferences.contextIsolation && !preferences.nodeIntegration);
  runInNewContext(source("preload.cjs"), {
    require: loader, process: {argv: preferences.additionalArguments}, window: new EventTarget(),
  });
  assert(exposed.voiceMapMaster);
  const api = portable ? exposed.voiceMapStorage : exposed.voiceMapDesktop;
  assert.equal(!!exposed.voiceMapDesktop, !portable);
  assert.equal(!!exposed.voiceMapStorage, portable);
  for (const [method, key] of Object.entries({
      listVoices:"voices", beginMap:"begin", openProduction:"production",
      issueCode:"issue-code", hexStatus:"hex-status", speakerCount:"speaker-count",
  })) {
    assert.equal(typeof api[method] === "function", !portable);
    assert.equal(handlers.has("studio:" + key), !portable);
  }
  assert.throws(() => handlers.get("studio:storageInfo")({
    sender:mixer.webContents, senderFrame:{url:"studio://local/"},
  }), /Unknown studio window/);
  assert.deepEqual(await api.storageInfo(), {models:null, exports:null});
  if (portable) {
    assert.equal(await api.pickStorage("models"), "models");
    assert.deepEqual(received, ["studio:storageInfo","studio:pickStorage"]);
  }
}
check(true).then(() => check(false)).then(() => {
  console.log("PASS · Portable storage IPC, native isolation and full desktop API");
}).catch(e => { console.error(e); process.exitCode = 1; });
