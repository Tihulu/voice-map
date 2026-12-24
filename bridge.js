// Access to the desktop engine is optional and explicitly enabled by the user.
// The temporary client credential is held in memory only.
export async function connectToStudio(code) {
  const match = code.trim().match(/^(\d{1,5})\.([\w-]{32})$/);
  if (!match || +match[1] < 1024 || +match[1] > 65535)
    throw Error("Paste the connection code shown by the desktop app.");
  const address = "http://127.0.0.1:" + match[1] + "/";
  let key = match[2],
    notify,
    renderId;
  async function call(op, args = [], raw = false, bytes = false) {
    let response;
    try {
      response = await fetch(address + op, {
        method: "POST",
        headers: {
          Authorization: "Bearer " + key,
          "Content-Type": raw ? "application/octet-stream" : "application/json",
        },
        body: raw ? args : JSON.stringify(args),
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
      });
    } catch {
      throw Error(
        "Cannot reach Voice Map. Keep the desktop app open and allow local network access in this browser.",
      );
    }
    if (!response.ok)
      throw Error((await response.json()).error || "Local render failed.");
    return bytes ? response : (await response.json()).value;
  }
  key = await call("pair");
  return {
    disconnect: () => call("disconnect"),
    hexStatus: () => call('hex-status'),
    hexTranscribe: (bytes,language='auto') => call('hex-transcribe/'+language,bytes,true),
    cancelHex: () => call('hex-cancel'),
    listVoices: () => call("voices"),
    speakerCount: () => call("speaker-count"),
    speakerFiles: () => call("speaker-files"),
    getSpeaker: (id) => call("speaker/" + id, [], false, true),
    releaseSpeakerFiles: () => call("release-speakers"),
    beginMap: async (options) => {
      renderId = await call("begin", [options]);
      return renderId;
    },
    appendMap: (id, bytes) => call("append/" + id, bytes, true),
    async renderMap(id) {
      let complete = false;
      const poll = async () => {
        try {
          const message = await call("progress");
          if (message && !complete) notify?.(message);
        } catch {}
        if (!complete) setTimeout(poll, 900);
      };
      poll();
      try {
        return await call("render", [id]);
      } finally {
        complete = true;
      }
    },
    readMap: async (id, position) =>
      new Uint8Array(
        await (await call("read", [id, position], false, true)).arrayBuffer(),
      ),
    closeMap: (id) => call("close", [id]),
    cancelMap: () => call("cancel", [renderId]),
    onProgress: (cb) => {
      notify = cb;
    },
    async openProduction(view) {
      const tab = window.open("about:blank", "_blank");
      if (!tab) throw Error("Allow this site to open a local production tab.");
      tab.opener = null;
      try {
        const url = await call("production", [view]);
        if (!url.startsWith(address + "open/"))
          throw Error("Unexpected production address.");
        tab.location.replace(url);
      } catch (e) {
        tab.close();
        throw e;
      }
    },
  };
}
