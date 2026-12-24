// Applied only to Turkish speech input. Keep in sync with engine/turkish.py.
const maximum = 240000;
const ones = "sıfır bir iki üç dört beş altı yedi sekiz dokuz".split(" ");
const tens = ["", "on", "yirmi", "otuz", "kırk", "elli", "altmış", "yetmiş", "seksen", "doksan"];
const scales = ["", "bin", "milyon", "milyar"];
const builtins = {
  "dr.": "doktor", "prof.": "profesör", "doç.": "doçent",
  "örn.": "örneğin", "vb.": "ve benzeri", "vs.": "vesaire",
  "t.c.": "türkiye cumhuriyeti", "tl": "türk lirası",
};
const numbers = /(?<![\p{L}\p{N}_%/])(?<![0-9][.,:+-])([+-]?)(%[ \t]*)?([0-9]{1,2}:[0-9]{2}|[0-9]{1,12}(?:,[0-9]{1,12})?)(%?)(?![\p{L}\p{N}_%/]|[.,:+-][0-9])/gu;
const suffixes = /(?<=[a-zçğıöşüâîû])['’ʼ](?=(?:[yns]?[aeıiuü]|n?[ıiuü]n|n?[dt][ae](?:n|ki|y[ıi][mz])?|y?l[ae]|l[ıiuü]|[ıiuü]nc[ıiuü]|[dt][ıiuü]r)(?![\p{L}\p{N}_]))/gu;
const lower = s => s.normalize("NFC").replaceAll("I","ı").replaceAll("İ","i").toLowerCase().replaceAll("i\u0307","i");
const word = c => c && /[\p{L}\p{N}_]/u.test(c);
const tooLong = (s,n) => typeof s !== "string" || s.length > 2*n || (s.length > n && [...s].length > n);

function terms(text, dictionary) {
  if (tooLong(dictionary,4000)) throw Error("Use up to 4,000 characters for pronunciations.");
  const values = new Map(Object.entries(builtins));
  const lines = dictionary.split("\n").filter(line=>line.trim());
  if (lines.length > 100) throw Error("Use up to 100 pronunciation entries.");
  for (const raw of lines) {
    const line = lower(raw), split = line.indexOf("=");
    const left = line.slice(0,split).trim(), right = line.slice(split+1).trim();
    if (split < 0 || !left || !right || tooLong(left,80) || tooLong(right,160))
      throw Error("Use word = reading on each line (up to 80 and 160 characters).");
    values.set(left,right);
  }

  // One literal pass. Do not execute user terms as regular expressions or
  // substitute into replacement strings a second time.
  const groups = new Map();
  for (const key of [...values.keys()].sort((a,b)=>b.length-a.length)) {
    if (!groups.has(key[0])) groups.set(key[0],[]);
    groups.get(key[0]).push(key);
  }
  const parts = [];
  let last = 0, size = [...text].length;
  for (let i=0; i<text.length; i++) {
    const keys = groups.get(text[i]);
    if (!keys || word(text[i-1])) continue;
    const key = keys.find(k=>text.startsWith(k,i) && !word(text[i+k.length]));
    if (!key) continue;
    const value = values.get(key);
    size += [...value].length - [...key].length;
    if (size > maximum) throw Error("Split this expanded script into shorter sections.");
    parts.push(text.slice(last,i),value);
    last = i + key.length;
    i = last - 1;
  }
  return parts.join("") + text.slice(last);
}

function integer(digits) {
  if (digits.startsWith("0")) return [...digits].map(d=>ones[d]).join(" ");
  let n = Number(digits);
  const words = [];
  for (let scale=3; scale>=0; scale--) {
    const block = Math.floor(n / 1000**scale);
    n %= 1000**scale;
    if (!block) continue;
    if (scale !== 1 || block !== 1) {
      const hundreds = Math.floor(block / 100), tail = block % 100;
      if (hundreds > 1) words.push(ones[hundreds]);
      if (hundreds) words.push("yüz");
      if (tail >= 10) words.push(tens[Math.floor(tail / 10)]);
      if (tail % 10) words.push(ones[tail % 10]);
    }
    if (scale) words.push(scales[scale]);
  }
  return words.join(" ");
}

function number(match, sign, prefix, value, suffix) {
  if (value.includes(":")) {
    const [hour,minute] = value.split(":");
    if (sign || prefix || suffix || +hour > 23 || +minute > 59) return match;
    if (+hour === 0 && minute === "00") return "sıfır sıfır";
    return integer(String(+hour)) + (minute === "00" ? "" : " " + integer(minute));
  }
  if (prefix && suffix) return match;
  return (sign === "-" ? "eksi " : sign === "+" ? "artı " : "") +
    (prefix || suffix ? "yüzde " : "") + value.split(",").map(integer).join(" virgül ");
}

export function turkishReading(text, dictionary = "") {
  if (tooLong(text,80000)) throw Error("Use a script of up to 80,000 characters.");
  const result = terms(lower(text),dictionary).replace(numbers,number).replace(suffixes,"");
  if (tooLong(result,maximum)) throw Error("Split this expanded script into shorter sections.");
  return result;
}
