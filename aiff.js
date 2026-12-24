// AIFF stores a sample rate as an 80-bit extended float with an explicit
// integer bit. Only integer sample rates can be represented in a PCM WAV.
function sampleRate(view) {
  const exponent = view.getUint16(8);
  const fraction = view.getUint32(10) + view.getUint32(14) / 2 ** 32;
  const hz = fraction * 2 ** (exponent - 16383 - 31);
  const rate = Math.round(hz);
  if (
    !Number.isFinite(hz) ||
    rate < 4000 ||
    rate > 384000 ||
    Math.abs(hz - rate) > 0.001
  )
    throw Error("Unsupported AIFF sample rate. Export at 44.1 or 48 kHz.");
  return rate;
}
const code = (view, pos) =>
  String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + pos, 4));

// Never read a whole SSND or metadata chunk. Offsets and chunk lengths must
// stay unsigned even when the file crosses the signed 32-bit boundary.
export async function inspectAiff(blob, head) {
  const container = code(head, 8);
  const limit = 8 + head.getUint32(4);
  if (limit > blob.size)
    throw Error(
      "Incomplete AIFF. The file is shorter than its header indicates.",
    );
  let common, sound;
  for (let at = 12, n = 0; at + 8 <= limit; n++) {
    if (n >= 16384) throw Error("Too many chunks in this AIFF recording.");
    const header = new DataView(await blob.slice(at, at + 8).arrayBuffer());
    const name = code(header, 0),
      size = header.getUint32(4),
      start = at + 8;
    if (start + size > limit)
      throw Error("An AIFF chunk extends beyond the end of the recording.");
    if (name === "COMM") {
      const aifc = container === "AIFC";
      if (size < (aifc ? 22 : 18))
        throw Error("Incomplete AIFF channel information.");
      const v = new DataView(
        await blob.slice(start, start + (aifc ? 22 : 18)).arrayBuffer(),
      );
      const channels = v.getUint16(0),
        frames = v.getUint32(2),
        bits = v.getUint16(6),
        rate = sampleRate(v);
      if (!frames) throw Error("The AIFF recording contains no samples.");
      if (channels !== 1 && channels !== 2)
        throw Error(
          "This AIFF has " +
            channels +
            " channels. Export mono or stereo tracks first.",
        );
      const codec = aifc ? code(v, 18) : "NONE";
      const format = codec.toLowerCase();
      const floating = format === "fl32" || format === "fl64";
      if (
        !floating &&
        !["none", "twos", "sowt", "in24", "in32", "lpcm"].includes(format)
      )
        throw Error(
          "Unsupported AIFF-C codec (" +
            codec +
            "). Export uncompressed AIFF or PCM WAV.",
        );
      if (
        floating
          ? bits !== Number(format.slice(2))
          : ![8, 16, 24, 32].includes(bits)
      )
        throw Error("Unsupported AIFF bit depth. Export 16-bit or 24-bit PCM.");
      common = {
        container,
        codec,
        channels,
        frames,
        bits,
        rate,
        align: (channels * bits) / 8,
        type: floating ? 3 : 1,
        bigEndian: format !== "sowt",
        rateBytes: [...new Uint8Array(v.buffer, 8, 10)],
      };
    } else if (name === "SSND") {
      if (size < 8) throw Error("Incomplete AIFF audio data.");
      const skip = new DataView(
        await blob.slice(start, start + 4).arrayBuffer(),
      ).getUint32(0);
      if (skip > size - 8) throw Error("Invalid AIFF audio offset.");
      sound = { offset: start + 8 + skip, bytes: size - 8 - skip };
    }
    if (common && sound) break;
    at = start + size + (size % 2);
  }
  if (!common || !sound)
    throw Error("AIFF is missing its channel information or sound data.");
  if (common.frames * common.align > sound.bytes)
    throw Error(
      "This AIFF ends before its last sample. Check the original file or re-export it.",
    );
  return { ...common, offset: sound.offset };
}

// Reference the original sample bytes for long splits and trims. Omit
// markers that belong to the old timeline, and keep the original encoding.
export function sliceAiff({ blob, meta: m }, first, last) {
  const frames = last - first,
    aifc = m.container === "AIFC";
  const size = frames * m.align,
    pad = size % 2;
  const buffer = new ArrayBuffer(aifc ? 72 : 54);
  const v = new DataView(buffer);
  const tag = (i, s) => {
    for (let k = 0; k < 4; k++) v.setUint8(i + k, s.charCodeAt(k));
  };
  tag(0, "FORM");
  v.setUint32(4, buffer.byteLength + size + pad - 8);
  tag(8, m.container);
  if (aifc) {
    tag(12, "FVER");
    v.setUint32(16, 4);
    v.setUint32(20, 0xa2805140);
  }
  const c = aifc ? 24 : 12;
  tag(c, "COMM");
  v.setUint32(c + 4, aifc ? 24 : 18);
  v.setUint16(c + 8, m.channels);
  v.setUint32(c + 10, frames);
  v.setUint16(c + 14, m.bits);
  new Uint8Array(buffer, c + 16, 10).set(m.rateBytes);
  if (aifc) tag(c + 26, m.codec);
  const data = buffer.byteLength - 16;
  tag(data, "SSND");
  v.setUint32(data + 4, size + 8);
  return new Blob(
    [
      buffer,
      blob.slice(m.offset + first * m.align, m.offset + last * m.align),
      new Uint8Array(pad),
    ],
    { type: "audio/aiff" },
  );
}

// The same byte shuffle handles WAV to AIFF edits and AIFF to WAV exports.
// No conversion via Float32 is needed, even for signed 32-bit PCM.
export function swapEncoding(bytes, m) {
  if (!m.container) return;
  const width = m.bits / 8;
  if (width === 1) {
    for (let i = 0; i < bytes.length; i++) bytes[i] ^= 128;
  } else if (m.bigEndian) {
    for (let i = 0; i < bytes.length; i += width)
      for (let j = 0; j < Math.floor(width / 2); j++) {
        const a = i + j,
          b = i + width - 1 - j,
          saved = bytes[a];
        bytes[a] = bytes[b];
        bytes[b] = saved;
      }
  }
}
