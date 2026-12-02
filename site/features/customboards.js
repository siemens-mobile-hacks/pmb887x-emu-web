// Board configs the user loads from a .toml file (Device ▸ Custom .toml
// board config). The page keeps them (app.js, localStorage) and writes the
// one a run uses into /boards beside the bundled ones, so its `extends`
// finds them exactly as a bsp board's does. Pure code over boardText.

import { boardText, boardChain, boardHasDisplay, boardNameIn } from "./boards.js";

// id -> { file, text }: the boards loaded from a file, newest first
export const customBoards = new Map();

// far over any real board (the S75's chain is ~20 KiB); a file this big is
// something else picked by mistake
export const CUSTOM_MAX = 256 * 1024;

const EXTENDS_RE = /^[ \t]*extends[ \t]*=[ \t]*"([^"]+)"/m;

// The board a file builds on, as a key of boardText: its `extends` read the
// way qemu does from /boards, where the file is written. Only a bundled
// config counts. Natively qemu reads the path from the run directory, so
// one that climbs out of it (or is absolute) could open any file there.
function extendsTarget(text) {
  const ext = text.match(EXTENDS_RE)?.[1];
  if (ext == null) return { target: null };
  const parts = ext.split("/").filter((p) => p && p !== ".");
  const bad = ext.startsWith("/") || /[\\:]/.test(ext) || parts.includes("..");
  const target = parts.join("/");
  if (bad || !boardText.has(target) || customBoards.has(target.replace(/\.toml$/, ""))) {
    return { error: `Its extends = "${ext}" names no phone here. Use a bundled one, such as "siemens-s75.toml".` };
  }
  return { target };
}

// "siemens": the brand prefix of the first file in a chain that has one.
// The page tells Siemens from LG phones by the id (Siemens keys, the EFA
// sidecar), so a board built on an S75 has to start with "siemens-" too.
function brandOf(target) {
  for (const [file] of boardChain(target)) {
    const m = file.split("/").pop().match(/^([a-z0-9]+)-/);
    if (m) return m[1];
  }
  return null;
}

// "s75-bt" from "S75 BT.toml"
function stemOf(fileName) {
  return fileName.replace(/\.toml$/i, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "board";
}

// A loaded file checked and named: { id, target } or { error } in words the
// Device screen shows. The id is "<brand>-custom-<file name>", made unique
// against the bundled boards and the other loaded ones.
export function checkCustomBoard(fileName, text) {
  if (!/\.toml$/i.test(fileName)) return { error: "A board config is a .toml file." };
  if (text.length > CUSTOM_MAX) return { error: `It is over ${CUSTOM_MAX >> 10} KiB, too big for a board config.` };
  if (text.includes("\0")) return { error: "It is not a text file." };
  const { target, error } = extendsTarget(text);
  if (error) return { error };
  const brand = target ? brandOf(target) : null;
  const base = `${brand ? brand + "-" : ""}custom-${stemOf(fileName)}`;
  let id = base;
  for (let n = 2; boardText.has(id + ".toml") || customBoards.has(id); n++) id = `${base}-${n}`;
  // the screen is what the page draws: a board without one stops at once
  boardText.set(id + ".toml", text);
  const shows = boardHasDisplay(id);
  boardText.delete(id + ".toml");
  if (!shows) return { error: "It has no screen ([peripheral.LCD0]), here or in what it extends, so it can't run here." };
  return { id, target };
}

// What the list calls it: the file's own [board] vendor and model, else the
// file name. Not its include's name: a board built on the S75 that names
// no model of its own is not a "Siemens S75".
export function customLabel(id) {
  const b = customBoards.get(id);
  return b ? boardNameIn(b.text) ?? b.file.replace(/\.toml$/i, "") : null;
}

// the bundled phone a loaded board extends, directly or through its
// includes' chain: "siemens-s75" (its keypad is the one to show)
export function customBase(id) {
  if (!customBoards.has(id)) return null;
  for (const [file] of boardChain(id + ".toml").slice(1)) {
    if (!file.includes("/")) return file.replace(/\.toml$/, "");
  }
  return null;
}
