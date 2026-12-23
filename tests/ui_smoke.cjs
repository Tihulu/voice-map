/* Run on the Linux build host with its installed Google Chrome and Node 22+. */
const { spawn } = require("node:child_process");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const assert = require("node:assert/strict");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "voice-map-ui-"));
const app = spawn(process.argv[2], ["--headless"], {
  env: { ...process.env, VM_DATA: path.join(work, "studio") },
  stdio: ["ignore", "pipe", "inherit"],
});
let browser;
function firstLine(stream) {
  return new Promise((ok, fail) => {
    let buf = "";
    stream.on("data", (b) => {
      buf += b;
      if (buf.includes("\n")) ok(buf.split("\n")[0]);
    });
    stream.on("error", fail);
  });
}
function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
async function run() {
  const appURL = await firstLine(app.stdout);
  browser = spawn(
    process.env.CHROME_BIN || "google-chrome",
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      "--remote-debugging-port=0",
      "--window-size=1280,950",
      "--user-data-dir=" + path.join(work, "chrome"),
      appURL,
    ],
    { stdio: "ignore" },
  );
  const portFile = path.join(work, "chrome", "DevToolsActivePort");
  for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await delay(100);
  const port = fs.readFileSync(portFile, "utf8").split("\n")[0];
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    const pages = await (
      await fetch("http://127.0.0.1:" + port + "/json/list")
    ).json();
    page = pages.find(
      (x) => x.type === "page" && x.url.startsWith("http://127.0.0.1:"),
    );
    if (!page) await delay(100);
  }
  assert(page, "Studio tab missing");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, fail) => {
    ws.onopen = ok;
    ws.onerror = fail;
  });
  let seq = 0;
  const waiting = new Map(),
    errors = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    } else if (m.method === "Runtime.exceptionThrown")
      errors.push(m.params.exceptionDetails.text);
  };
  function cmd(method, params = {}) {
    return new Promise((ok, fail) => {
      const id = ++seq;
      waiting.set(id, (r) =>
        r.error ? fail(Error(JSON.stringify(r.error))) : ok(r.result),
      );
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const r = await cmd("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (r.exceptionDetails) throw Error(r.exceptionDetails.text);
    return r.result.value;
  }
  await cmd("Runtime.enable");
  for (let i = 0; i < 80; i++) {
    if (
      await evaluate(
        "document.getElementById('platform')?.textContent.includes(' · ')",
      )
    )
      break;
    await delay(100);
  }
  assert(
    await evaluate(
      "document.getElementById('platform').textContent.includes(' · ')",
    ),
  );
  await evaluate("document.querySelector('[data-page=models]').click()");
  assert(await evaluate("!document.getElementById('models').hidden"));
  await evaluate(
    "document.querySelector('[data-page=training]').click(); document.getElementById('trainDo').click()",
  );
  await delay(120);
  assert(
    await evaluate(
      "document.getElementById('msg').textContent.includes('name')",
    ),
  );
  await evaluate("document.getElementById('recordMic').click()");
  for (let i = 0; i < 80; i++) {
    if (
      await evaluate(
        "document.getElementById('recordMic').textContent.includes('Finish')",
      )
    )
      break;
    await delay(100);
  }
  assert(
    await evaluate(
      "document.getElementById('recordMic').textContent.includes('Finish')",
    ),
  );
  await delay(1100);
  await evaluate("document.getElementById('recordMic').click()");
  for (let i = 0; i < 80; i++) {
    if (
      await evaluate(
        "document.getElementById('samples').value.includes('mic-')",
      )
    )
      break;
    await delay(100);
  }
  assert(
    await evaluate("document.getElementById('samples').value.includes('mic-')"),
  );
  await evaluate(
    "document.querySelector('[data-page=studio]').click(); const m=document.getElementById('mode');m.value='pixit';m.dispatchEvent(new Event('change'))",
  );
  assert(await evaluate("!document.getElementById('privateModel').hidden"));
  await evaluate(
    "channels=[{path:document.getElementById('samples').value,model:'',pitch:0}];report={anchors:[[0,0.5]],review:[{start:0.5,end:1,people:[1]}]};drawChannels()",
  );
  assert.equal(
    await evaluate("document.getElementById('reviewRange').options.length"),
    2,
  );
  await evaluate(
    "document.querySelector('#review details').open=true;document.getElementById('reviewRange').value='1';[...document.querySelectorAll('#review button')].find(b=>b.textContent==='Play passage').click()",
  );
  assert(
    await evaluate(
      "document.querySelector('#review audio').src.endsWith('#t=0.5,1')",
    ),
  );
  await evaluate("document.querySelector('nav [data-goal=music]').click()");
  assert(await evaluate("document.getElementById('p_prompt') !== null"));
  await evaluate(
    "const mode=document.getElementById('p_mode');mode.value='layer';mode.dispatchEvent(new Event('change'))",
  );
  assert(
    await evaluate(
      "document.getElementById('p_instrument') !== null && document.getElementById('p_source') !== null",
    ),
  );
  await evaluate("document.querySelector('nav [data-goal=narrate]').click()");
  assert(await evaluate("document.getElementById('p_text') !== null"));
  await evaluate("document.querySelector('nav [data-page=hardware]').click()");
  for (
    let n = 0;
    n < 40 &&
    !(await evaluate(
      "document.getElementById('computePanel').textContent.includes('CPU')",
    ));
    n++
  )
    await delay(100);
  assert(
    await evaluate(
      "document.getElementById('computePanel').textContent.includes('CPU')",
    ),
  );
  await evaluate("document.querySelector('nav [data-page=home]').click()");
  assert.equal(errors.length, 0);
  if (process.env.VM_SCREENSHOT) {
    const shot = await cmd("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(
      process.env.VM_SCREENSHOT,
      Buffer.from(shot.data, "base64"),
    );
  }
  ws.close();
  console.log(
    "Studio navigation, form validation and PixIT controls and local microphone recording passed in Chrome.",
  );
}
run()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => {
    browser?.kill();
    app.kill();
    setTimeout(() => {
      try {
        fs.rmSync(work, { force: true, recursive: true });
      } catch {}
    }, 400);
  });
