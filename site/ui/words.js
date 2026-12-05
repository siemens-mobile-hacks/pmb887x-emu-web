// The UI's words where the page in a browser and the page in an app differ.
// s is the page's state (U.s): native is true in the desktop and Android
// apps, hostName is what the app calls the machine it runs on, and shell
// names the app ("electron", "android"; null on the web) for the words about
// its own settings.

// What works, as What to expect and Help ▸ What works say it: only what this
// engine can do, as the Setup rows show it (no mic from a qemu without MIC),
// and this phone (no memory card for a CX70: card is cardSlot's answer)
export function worksWords(s, card = true) {
  const have = ["GPRS", "Java", (s.soundSupported || s.capsPending) && "sound", s.micSupported && "mic",
    card && "memory card", "typing on your keyboard"].filter(Boolean);
  return have.join(", ") + "." + (s.relayAvail ? " Calls and SMS." : "");
}

// The phone running, else the one picked, has a memory card slot. A board
// not read yet (boards.tar still on its way) is taken to have one.
export function cardSlot(s, B) {
  const dev = (s.running ? s.ranDevice : null) ?? s.currentDevice;
  return !dev || !B.boardKnown(dev) || B.boardHasSdSlot(dev);
}

export function hostWords(s) {
  if (!s.native) {
    return {
      about: "qemu-pmb887x, compiled to WebAssembly, runs the firmware in your browser. Files you pick never leave your computer.",
      tagline: "Run real Siemens and compatible firmware in your browser.",
      cached: "Cached in this browser",
      noCache: "Browser cache unavailable",
      dlCached: "Downloaded firmware is cached in this browser.",
      dlNoCache: "This browser can't cache it, so it downloads on every Start.",
      copyLasts: "until you close this page",
      saveTo: "Save to your computer:",
      micDenied: "No permission for the microphone. Allow it when the browser asks, or in this site's settings.",
      folderDenied: () => "Allow it when the browser asks, or in this site's settings.",
      noFolderApi: (coarse) => (coarse ? "Chrome, Edge (PC only)" : "Chrome, Edge"),
      cantRun: "The emulator can't run on this page.",
      tryAgain: "Reload the page.",
    };
  }
  const micWhere = s.shell === "electron" ? " Allow this app in your system's privacy settings."
    : s.shell === "android" ? " Allow it when Android asks, or in the app's settings."
    : "";
  return {
    about: `qemu-pmb887x runs the firmware on ${s.hostName}. Files you pick never leave it.`,
    tagline: `Run real Siemens and compatible firmware on ${s.hostName}.`,
    cached: "Cached in this app",
    noCache: "Cache unavailable",
    dlCached: "Downloaded firmware is cached in this app.",
    dlNoCache: "This app can't cache it, so it downloads on every Start.",
    copyLasts: "until you close the app",
    saveTo: s.shell === "android" ? "Save to this device:" : "Save to your computer:",
    micDenied: "No permission for the microphone." + micWhere,
    folderDenied: (write) => `Pick a folder you can ${write ? "write to" : "read"}.`,
    noFolderApi: () => "Not in this app yet",
    cantRun: "The emulator can't run in this app.",
    tryAgain: "Restart the app.",
  };
}
