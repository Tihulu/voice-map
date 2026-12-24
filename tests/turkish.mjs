// Pure text fixtures only. Compare the desktop and browser normalization paths.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const { turkishReading } = await import(pathToFileURL(join(process.argv[2] || "web","turkish.js")));

const cases = [
  ["I İ ı i I\u0307 i\u0307 ÇĞÖŞÜ", "ı i ı i i i çğöşü"],
  ["IĞDIR'DAN İZMİR’E, Ankara'da, Türkiye’nin.", "ığdırdan izmire, ankarada, türkiyenin."],
  ["İstanbul’dayım. Ayşe'yle İstanbul'dan.", "istanbuldayım. ayşeyle istanbuldan."],
  ["Ege'nin, Ege’ye, EGEʼDEYİZ. Çağıl'ın, İzmir'den.", "egenin, egeye, egedeyiz. çağılın, izmirden."],
  ["Iğdır'daki İstanbul'daydı, Ankara'ya gitti.", "ığdırdaki istanbuldaydı, ankaraya gitti."],
  ["Kars'tayken, İzmir'deydik. Ege'dekilerin, Van Gölü'ndeki.", "karstayken, izmirdeydik. egedekilerin, van gölündeki."],
  ["İzmit’teydiniz, Bursa’daymışım. Ela'nın, Ali'yi, Ece'yle.", "izmitteydiniz, bursadaymışım. elanın, aliyi, eceyle."],
  ["Cagil'ın Cagilʼdan Cagil’da. Ege'ye, Ege'nin.", "çağılın çağıldan çağılda. e ge ye, e genin.", "Cagil = Çağıl\nEge = e ge\nEge'ye = e ge ye\nda = da a"],
  ["Ahmet’i, Ahmet'ten, Zeynep'in, Berk'e.", "ahmedi, ahmetten, zeynepin, berke.", "Ahmet'i = ahmedi"],
  ["I'm, we'll, don't, you’re, it’s, d'un, l'a, O’Neill. Ege'deyizx.", "ı'm, we'll, don't, you’re, it’s, d'un, l'a, o’neill. ege'deyizx."],
  ["C\u0327ag\u0306ıl S\u0327EN", "çağıl şen"],
  ["Istanbul, cagil. O'Connor. Rock'n'roll.", "ıstanbul, cagil. o'connor. rock'n'roll."],
  ["Prof. Dr. Işık ve Doç. Elif.", "profesör doktor ışık ve doçent elif."],
  ["T.C. 25 TL, örn. ev vb.", "türkiye cumhuriyeti yirmi beş türk lirası, örneğin ev ve benzeri"],
  ["0 1 11 20 85 100 101 1000 1001", "sıfır bir on bir yirmi seksen beş yüz yüz bir bin bin bir"],
  ["2026'da 1000000 1234567890", "iki bin yirmi altıda bir milyon bir milyar iki yüz otuz dört milyon beş yüz altmış yedi bin sekiz yüz doksan"],
  ["% 10, %12,5 ve 15%. -3,14 +2 0,05 007", "yüzde on, yüzde on iki virgül beş ve yüzde on beş. eksi üç virgül on dört artı iki sıfır virgül sıfır beş sıfır sıfır yedi"],
  ["Saat 08:05'te, 9:00, 14:30, 00:00.", "saat sekiz sıfır beşte, dokuz, on dört otuz, sıfır sıfır."],
  ["24:10 12:60 16:40:00 v0.7.8 2.45 30/12/2026 2026-12-30 A7 2B 1234567890123", "24:10 12:60 16:40:00 v0.7.8 2.45 30/12/2026 2026-12-30 a7 2b 1234567890123"],
  ["DAW'dan, DAW studio. MYDAW daw_1.", "davdan, stüdyo. mydaw daw_1.", "DAW = dav\r\n\nDAW studio = stüdyo\n"],
  ["a.b axb C++ [mix] X+Y $test", "$& axb si artı artı bölüm yedek test", "a.b = $&\nC++ = si artı artı\n[mix] = bölüm\nX+Y = yedek\n$test = test"],
  ["A B İ I i ı", "b a ipek ay ipek ay", "a=b\nb=a\nİ=ipek\nI=ay"],
  ["İZMİR, Cagil", "izmir, çağıl", "Cagil = Çağıl"],
  ["a".repeat(80000), "a".repeat(80000)],
  // null means both implementations must reject the input.
  ["a".repeat(80001), null],
  ["a", null, "x".repeat(4001)],
  ["a", null, "a=b\n".repeat(101)],
  ["a", null, "a="],
  ["a", null, "word only"],
  ["a", null, "=reading"],
  ["a", null, "x".repeat(81) + "=y"],
  ["a", null, "x=" + "y".repeat(161)],
  ["a ".repeat(2000), null, "a=" + "x".repeat(160)],
  ["999999999999 ".repeat(6000), null],
];
const inputs = cases.map(([text, expected, dictionary = ""],i) => {
  if (expected === null) assert.throws(() => turkishReading(text,dictionary), Error, "Browser case " + i);
  else assert.equal(turkishReading(text,dictionary), expected, "Browser case " + i);
  return [text,dictionary];
});
const run = spawnSync("python3", ["-B", "-c", `
import json
import sys
from engine.turkish import turkish_reading
out = []
for text, dictionary in json.load(sys.stdin):
    try:
        out.append(turkish_reading(text, dictionary))
    except ValueError:
        out.append(None)
json.dump(out, sys.stdout)
`], { encoding:"utf8", input:JSON.stringify(inputs) });
assert.equal(run.status,0,run.stderr);
const native = JSON.parse(run.stdout);
assert.equal(native.length,cases.length);
cases.forEach(([,expected],i)=>assert.equal(native[i],expected,"Desktop case " + i));
console.log("PASS · Turkish reading parity, casing, numbers, times, suffixes, literal pronunciation overrides and expansion limits");

const {excerpt,delivery} = await import(pathToFileURL(join(process.argv[2] || "web","narrator-tools.js")));
const settings = { language:"tr-cem", pronunciations:"Cagil = Çağıl" };
const input = {value:"Dr. Cagil geldi. Ege’deyiz.",selectionStart:0,selectionEnd:0};
assert.deepEqual(excerpt(input, settings),{text:"Dr. Cagil geldi.",reading:"doktor çağıl geldi."});
input.selectionStart = input.value.indexOf("Ege");
input.selectionEnd = input.value.length;
assert.deepEqual(excerpt(input, settings),{text:"Ege’deyiz.",reading:"egedeyiz."});
assert.equal(excerpt(input,{language:"en"}).reading,"Ege’deyiz.");
assert.throws(()=>excerpt({value:"   ",selectionStart:0,selectionEnd:0},settings));
assert.equal(excerpt({value:"a".repeat(300),selectionStart:0,selectionEnd:300},settings).text.length,240);
assert.equal(delivery.steady.speed,0.95);
assert.equal(delivery.standard.rhythmVariation,0.8);
console.log("PASS · Selected words, Turkish titles and bounded preview length");
