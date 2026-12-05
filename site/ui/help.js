// Help: one wide screen on desktop, a list of pages on the phone.

import { h } from "./vdom.js";
import { U } from "./ctx.js";
import { row, lab, txt, infoBox, greenBtn } from "./widgets.js";
import { hostWords, worksWords, cardSlot } from "./words.js";

const SOURCE_URL = "https://github.com/siemens-mobile-hacks/pmb887x-emu-web";

const KEYS = [
  ["Left soft key", "F1"], ["Right soft key", "F2"], ["Call", "F3"], ["End", "Esc or F4"],
  ["Joystick", "Arrows"], ["Joystick press", "Enter"], ["Clear", "Backspace"],
  ["*", "` or Num *"], ["#", "/ or Num /"], ["Volume -", "- or Num -"], ["Volume +", "= or Num +"],
  ["Play", "F6"], ["PTT", "F7"], ["Camera", "F8"], ["Browser", "F9"], ["Music", "On screen only"],
];
const DIGITS = "Digits are 0–9. The numpad keeps the phone's layout: its 7 8 9 press 1 2 3.";
// the S75's and EL71's symbol picker has no "`" (keyboards.js), so there it types nothing
const TYPING_KEYS = "While typing, - = / and ` type their characters (` where the phone has one); volume, # and * move to the numpad.";
const works = () => worksWords(U.s, cardSlot(U.s, U.B));
const NOT_YET = "Camera, vibration, key clicks, SRT, IrDA, Bluetooth, backlight, flashlight, FM radio on the E71, MP3 on the S75.";

const keyRows = (list) => h("div", { class: "ktab" }, list.map(([k, v]) => row({ label: k, value: v })));
const testNumbers = () => infoBox([["7777", "Answers SMS"], ["300", "Echo call"], ["*100#", "USSD balance"]]);

function aboutText() {
  return hostWords(U.s).about
    + (U.s.relayAvail ? ` Calls, SMS and GPRS go through ${location.host}.` : "");
}

// the page's version.json, which a page served from site/ has not
function versionBox() {
  const v = U.s.version;
  return v ? infoBox([["Version", v.version], v.commit ? ["Build", v.commit] : null]) : null;
}

export function copyDiagBtn({ line2 = null } = {}) {
  const S = U.S;
  return greenBtn({
    text: S.diagWord ?? "Copy diagnostics", test: "copy-diagnostics", line2,
    onClick: async () => {
      const ok = await U.B.copyDiagnostics();
      S.diagWord = ok ? "Copied" : "Clipboard blocked";
      U.invalidate();
      clearTimeout(S.diagTimer);
      S.diagTimer = setTimeout(() => { S.diagWord = null; U.invalidate(); }, 1600);
    },
  });
}

const openSource = () => window.open(SOURCE_URL, "_blank", "noopener");

export const HELP_PAGES = {
  "help-keys": { pic: "0166", title: "Keys",
    body: () => [keyRows(KEYS), txt(DIGITS), txt(TYPING_KEYS)] },
  "help-typing": { pic: "1303", title: "Typing",
    body: () => [
      txt("With Type letters on, type into any text box on the phone."),
      txt("Each letter becomes the key presses the phone needs. Shift+Enter starts a new line, Backspace erases."),
      txt("T9 must be off and the phone should be set to the same language as your keyboard for this to work."),
      txt(TYPING_KEYS),
      txt("Capital letters and special characters might not work in every text input."),
    ] },
  "help-works": { pic: "1373", title: "What works",
    body: () => [lab("Works:"), txt(works()), lab("Not yet:"), txt(NOT_YET)] },
  "help-calls": { pic: "1300", title: "Calls and SMS",
    body: () => [
      txt("A phone started with the virtual SIM and with \"Calls, SMS, USSD\" checked gets a number on this site. While the phone runs, \"Online now\" lists the other phones that show their number. Your number stays with this browser. Anyone who knows it can call it, listed or not."),
      lab("Test numbers:"), testNumbers(),
    ] },
  "help-about": { pic: "1373", title: "About",
    body: () => [
      txt(aboutText()),
      versionBox(),
      lab("Source:"),
      greenBtn({ text: "pmb887x-emu-web", line2: "on GitHub", onClick: openSource }),
      lab("Report a problem:"),
      copyDiagBtn(),
    ] },
};

export function helpList() {
  return [
    row({ label: "Keys", chev: true, onClick: () => U.open("help-keys") }),
    row({ label: "Typing", chev: true, onClick: () => U.open("help-typing") }),
    row({ label: "What works", chev: true, onClick: () => U.open("help-works") }),
    // the relay's: where there is none, neither are calls and SMS
    U.s.relayAvail ? row({ label: "Calls and SMS", chev: true, onClick: () => U.open("help-calls") }) : null,
    row({ label: "About", chev: true, onClick: () => U.open("help-about") }),
  ];
}

// desktop 108: everything on one wide screen
export function helpDesk() {
  return h("div", { class: "cols cols3" },
    h("div", null, lab("Keys on your keyboard:"), keyRows(KEYS.slice(0, 11)), txt(DIGITS), txt(TYPING_KEYS)),
    h("div", null, lab("More keys:"), keyRows(KEYS.slice(11)),
      U.s.relayAvail ? [lab("Calls and SMS:"), testNumbers()] : null,
      lab("About:"), txt(aboutText()), versionBox(),
      greenBtn({ text: "Source on GitHub", onClick: openSource })),
    h("div", null,
      lab("Typing:"),
      txt("With Type letters on, type into any text box. Shift+Enter starts a new line, Backspace erases. T9 must be off and phone language should match your keyboard. Does not work well in every text input."),
      lab("What works:"), txt(works()),
      lab("Not yet:"), txt(NOT_YET),
      lab("Report a problem:"), copyDiagBtn()));
}
