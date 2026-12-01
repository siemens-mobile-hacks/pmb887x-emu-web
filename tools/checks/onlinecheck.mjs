// Online now between pages (doc/web/gsm-relay.md "Online now", handoff README
// 4.7): boots phones in separate browser contexts on one serve.mjs with a
// relay, and checks what each page's Online now shows as the others join,
// hide their number, change their nickname and leave.
//
//   node tools/checks/onlinecheck.mjs --port P --relay host:port [--norelay-port Q]
//       [--flash id (default s75-v40)] [--out dir]
//
// --port: a serve.mjs started with GSM_RELAY=<--relay>. --relay: that relay's
// TCP port, where the tool also connects 14 phones of its own (hello and
// presence only) for Show more / Show less. --norelay-port: a serve.mjs
// without a relay, where a booted phone must have no Online now at all.
// Phone A is the phone layout (390x844 at 3x), B the desktop (1280x900), C
// the phone layout again. Screenshots go to --out (tests/results/online).
import { chromium } from "playwright-core";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { parseArgs } from "../lib/argv.mjs";
import { ROOT, flashFiles } from "../lib/boards.mjs";
import { bootOwnFlash, sel } from "../lib/page.mjs";

const { opt } = parseArgs(process.argv.slice(2), {
  values: ["port", "relay", "norelay-port", "flash", "out"],
  usage: "node tools/checks/onlinecheck.mjs --port P --relay host:port [--norelay-port Q] [--flash id] [--out dir]",
});
const PORT = opt("port", "");
const RELAY = opt("relay", "");
if (!PORT || !RELAY) {
  console.error("--port and --relay are needed");
  process.exit(2);
}
const NORELAY = opt("norelay-port", "");
const FLASH = flashFiles(opt("flash", "s75-v40"));
const OUT = path.resolve(opt("out", path.join(ROOT, "tests", "results", "online")));
fs.mkdirSync(OUT, { recursive: true });

const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true };
const DESK = { viewport: { width: 1280, height: 900 } };
const EMPTY = "Nobody else is online. Open this page in another tab for a second phone to call.";
const NONE_SHOWN = "Nobody else shows their number.";

let fails = 0;
function ok(name, cond, extra = "") {
  if (!cond) fails++;
  console.log(`${cond ? "ok  " : "FAIL"} ${name}${extra ? "  — " + extra : ""}`);
}

const browser = await chromium.launch({ headless: true });
const errors = [];

async function open(name, layout, port = PORT) {
  const ctx = await browser.newContext(layout);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => errors.push(`${name}: ${String(e).slice(0, 200)}`));
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle" });
  await page.waitForSelector("#ui .scr", { timeout: 20000 });
  return { name, page, ctx, layout };
}

// Show my number and the nickname as the SIM & network screen sets them
const presetPresence = (p, show, nick) => p.page.evaluate(([show, nick]) => {
  const U = window.__uiCtx;
  Object.assign(U.S.set, { showNum: show, nick });
  U.pushSettings();
  U.invalidate();
}, [show, nick]);

async function boot(p) {
  await bootOwnFlash(p.page, FLASH, { startup: "ONLINE" });
  await p.page.waitForFunction(() => window.__ui.state === "running", null, { timeout: 240000 });
  if (p.layout === PHONE) await p.page.click(sel("open-controls"));
}

const waitNumber = async (p) => {
  await p.page.waitForFunction(() => window.__uiCtx.B.s.relay?.number && window.__uiCtx.B.s.relay.online,
    null, { timeout: 240000 });
  p.number = await p.page.evaluate(() => window.__uiCtx.B.s.relay.number);
  return p.number;
};

// what the page's Online now shows: its label, the box's text, the entries
// drawn (not cut), Show more / Show less, and the relay object's list
const read = (p) => p.page.evaluate(() => {
  const lab = [...document.querySelectorAll("#ui p.lab")].find((e) => /^Online now/.test(e.textContent));
  const box = lab?.nextElementSibling?.matches("p.nums") ? lab.nextElementSibling : null;
  const more = [...document.querySelectorAll("#ui button.gbs")].find((b) => /^Show (more|less)$/.test(b.textContent));
  const shown = !!document.querySelector('[data-test="show-number"]');
  const online = window.__uiCtx.B.s.relay?.online ?? null;
  return {
    label: lab?.textContent ?? null,
    text: box?.textContent ?? null,
    entries: box?.id === "ui-online" ? [...box.querySelectorAll(".n")].filter((s) => !s.hidden).map((s) => s.textContent.replace(/,( …)?$/, "")) : [],
    more: more?.textContent ?? null,
    showRow: shown,
    online: online && { others: online.others, numbers: online.numbers.map((e) => e.nick ? `${e.number} (${e.nick})` : e.number) },
  };
});

// until fn(read) holds; the time it took (ms), or -1
async function until(p, fn, ms = 10000) {
  const t0 = Date.now();
  for (;;) {
    const r = await read(p);
    if (fn(r)) return Date.now() - t0;
    if (Date.now() - t0 > ms) {
      console.log(`  ${p.name} now: ${JSON.stringify(r)}`);
      return -1;
    }
    await new Promise((res) => setTimeout(res, 250));
  }
}

async function shot(p, file) {
  await p.page.evaluate(() => {
    const lab = [...document.querySelectorAll("#ui p.lab")].find((e) => /^Online now/.test(e.textContent));
    lab?.scrollIntoView({ block: "center" });
  });
  await p.page.waitForTimeout(400);
  const f = path.join(OUT, file);
  await p.page.screenshot({ path: f });
  console.log(`  screenshot ${f}`);
}

const entry = (p, nick) => (nick ? `${p.number} (${nick})` : p.number);
const sortNum = (a) => [...a].sort((x, y) => x.localeCompare(y, "en", { numeric: true }));

// phones of the tool's own, straight on the relay's TCP port: hello + presence
function imsiLv(imsi) {
  const d = [...imsi].map(Number);
  const out = [(d[0] << 4) | 1 | (d.length % 2 ? 8 : 0)];
  const rest = [...d.slice(1), ...(d.length % 2 ? [] : [15])];
  for (let i = 0; i < rest.length; i += 2) out.push(rest[i] | (rest[i + 1] << 4));
  return [out.length, ...out];
}
const frame = (t, payload) => Buffer.from([t.charCodeAt(0), payload.length, ...payload]);
function fakePhone(number, nick) {
  const [host, port] = RELAY.split(":");
  const s = net.connect(Number(port), host);
  s.on("error", () => {});
  s.on("data", () => {});
  s.write(Buffer.concat([frame("H", imsiLv(`00101000009${number}`.slice(-15))),
    frame("O", [1, ...Buffer.from(nick)])]));
  return s;
}

const pages = [];
try {
  /* ---------------- one phone alone ---------------- */
  const A = await open("A", PHONE);
  pages.push(A);
  await presetPresence(A, true, "Max");
  await boot(A);
  await waitNumber(A);
  console.log(`A is ${A.number}`);
  ok("A alone: 'Nobody else is online…'", await until(A, (r) => r.text === EMPTY && r.label === "Online now · 0:", 15000) >= 0);
  await shot(A, "phone-alone.png");

  /* ---------------- B (desktop) and C (phone), and a page with no relay ---------------- */
  const B = await open("B", DESK);
  const C = await open("C", PHONE);
  pages.push(B, C);
  await presetPresence(B, true, "Anna");
  await presetPresence(C, false, "");
  let D = null;
  if (NORELAY) {
    D = await open("D", DESK, NORELAY);
    pages.push(D);
  }
  await Promise.all([B, C, D].filter(Boolean).map(boot));
  await Promise.all([waitNumber(B), waitNumber(C)]);
  console.log(`B is ${B.number}, C is ${C.number}`);

  const t1 = await until(A, (r) => r.online?.others === 2 && r.entries.join() === entry(B, "Anna"));
  ok("A lists B with its nickname, C counted but not listed", t1 >= 0, `${t1} ms`);
  ok("B lists A with its nickname", await until(B, (r) => r.entries.join() === entry(A, "Max") && r.label === "Online now · 1:") >= 0);
  const both = sortNum([entry(A, "Max"), entry(B, "Anna")]);
  ok("C lists A and B in ascending order", await until(C, (r) => r.entries.join() === both.join()) >= 0, both.join(", "));
  for (const p of [A, B, C]) {
    const r = await read(p);
    ok(`${p.name}: its own number is not in its list`, !r.online.numbers.some((e) => e.split(" ")[0] === p.number) &&
      !r.entries.some((e) => e.split(" ")[0] === p.number));
  }
  await shot(B, "desk-two.png");
  await shot(C, "phone-two.png");

  /* ---------------- B hides its number; C shows it with a nickname ---------------- */
  await B.page.click(sel("show-number"));
  const t2 = await until(A, (r) => r.text === NONE_SHOWN && r.label === "Online now · 0:");
  ok("B hides its number: A reads 'Nobody else shows their number.'", t2 >= 0, `${t2} ms`);
  await shot(A, "phone-none-shown.png");
  await C.page.click(sel("show-number"));
  await C.page.fill("#ui-nick-run", "Ваня");
  await C.page.press("#ui-nick-run", "Enter");
  const t3 = await until(A, (r) => r.entries.join() === entry(C, "Ваня"));
  ok("C shows its number, nickname committed with Enter: A lists it", t3 >= 0, `${t3} ms`);
  await C.page.fill("#ui-nick-run", "Ваня 2");
  await C.page.locator("#ui-nick-run").blur();
  const t4 = await until(B, (r) => r.entries.join() === sortNum([entry(A, "Max"), entry(C, "Ваня 2")]).join());
  ok("C's nickname committed on blur: B lists it", t4 >= 0, `${t4} ms`);
  await B.page.click(sel("show-number"));
  ok("B shows its number again", await until(A, (r) => r.entries.join() === sortNum([entry(B, "Anna"), entry(C, "Ваня 2")]).join()) >= 0);

  /* ---------------- many: Show more / Show less ---------------- */
  const names = ["Олег", "Kate", "", "Bob", "Ирина", "Sam", "", "Lena", "Tom", "Юля", "Ned", "", "Zoe", "Ива"];
  const fakes = names.map((n, i) => fakePhone(String(9100 + i * 7), n));
  const want = sortNum([entry(B, "Anna"), entry(C, "Ваня 2"), ...names.map((n, i) => (n ? `${9100 + i * 7} (${n})` : `${9100 + i * 7}`))]);
  for (const p of [A, B]) {
    const t = await until(p, (r) => r.online?.numbers.length === 16 && r.more === "Show more");
    const r = await read(p);
    const fits = p === A ? want : want.filter((e) => e !== entry(B, "Anna")).concat(entry(A, "Max"));
    ok(`${p.name}: 16 others listed, two lines drawn, Show more`, t >= 0 && r.entries.length < fits.length &&
      r.entries.join() === sortNum(fits).slice(0, r.entries.length).join(), `${r.entries.length} drawn: ${r.entries.join(", ")}`);
    await shot(p, `${p === A ? "phone" : "desk"}-many.png`);
    await p.page.click("#ui button.gbs:has-text('Show more')");
    const r2 = await read(p);
    ok(`${p.name}: Show more draws all, Show less`, await until(p, (x) => x.more === "Show less" && x.entries.length === fits.length) >= 0,
      `${r2.entries.length}`);
    await shot(p, `${p === A ? "phone" : "desk"}-many-open.png`);
    await p.page.click("#ui button.gbs:has-text('Show less')");
    ok(`${p.name}: Show less cuts to two lines again`, await until(p, (x) => x.more === "Show more" && x.entries.length < fits.length) >= 0);
  }
  for (const s of fakes) s.destroy();
  ok("the tool's phones gone: A back to B and C", await until(A, (r) => r.online?.others === 2 && r.more === null) >= 0);

  /* ---------------- C closes ---------------- */
  await C.ctx.close();
  pages.splice(pages.indexOf(C), 1);
  const t5 = await until(A, (r) => r.online?.others === 1 && r.entries.join() === entry(B, "Anna"));
  ok("C's page closes: gone from A's list and count", t5 >= 0, `${t5} ms`);

  /* ---------------- no relay ---------------- */
  if (D) {
    await D.page.waitForTimeout(3000);
    const r = await read(D);
    ok("no relay: no Online now, no Show my number", r.label === null && !r.showRow && !(await D.page.evaluate(() => !!window.__uiCtx.B.s.relay)));
    await shot(D, "desk-norelay.png");
  }
} catch (e) {
  fails++;
  console.log("FAIL", String(e?.stack ?? e).slice(0, 600));
}
for (const e of errors) console.log("PAGEERROR", e);
await browser.close();
console.log(fails || errors.length ? `\n${fails} failed, ${errors.length} page errors` : "\nall passed");
process.exit(fails || errors.length ? 1 : 0);
