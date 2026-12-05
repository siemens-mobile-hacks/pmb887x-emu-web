// site/features/sdcard.js: the FAT image round trip, and a pull into a folder (an
// in-memory stand-in for the File System Access API's directory handle).
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildImage, readImage, CardSync, geometry } from "../../site/features/sdcard.js";

let clock = 1_700_000_000_000;
const err = (name) => Object.assign(new Error(name), { name });

class MemFileHandle {
  kind = "file";
  constructor(name, data = new Uint8Array(0)) {
    this.name = name;
    this.data = data;
    this.mtime = ++clock;
  }
  async getFile() {
    return new File([this.data], this.name, { lastModified: this.mtime });
  }
  async createWritable() {
    const chunks = [];
    return {
      write: async (d) => { chunks.push(Buffer.from(d)); },
      close: async () => { this.data = new Uint8Array(Buffer.concat(chunks)); this.mtime = ++clock; },
    };
  }
}

class MemDir {
  kind = "directory";
  constructor(name = "") {
    this.name = name;
    this.kids = new Map();
  }
  async *entries() {
    yield* [...this.kids];
  }
  async getDirectoryHandle(n, { create } = {}) {
    let h = this.kids.get(n);
    if (!h) {
      if (!create) throw err("NotFoundError");
      this.kids.set(n, (h = new MemDir(n)));
    }
    if (h.kind !== "directory") throw err("TypeMismatchError");
    return h;
  }
  async getFileHandle(n, { create } = {}) {
    let h = this.kids.get(n);
    if (!h) {
      if (!create) throw err("NotFoundError");
      this.kids.set(n, (h = new MemFileHandle(n)));
    }
    if (h.kind !== "file") throw err("TypeMismatchError");
    return h;
  }
  async removeEntry(n) {
    const h = this.kids.get(n);
    if (!h) throw err("NotFoundError");
    if (h.kind === "directory" && h.kids.size) throw err("InvalidModificationError");
    this.kids.delete(n);
  }
}

const bytes = (s) => new TextEncoder().encode(s);
const text = (b) => new TextDecoder().decode(b);

test("an image reads back as the files it was built from", () => {
  const files = [
    { path: "photo.jpg", data: bytes("jpeg"), mtime: clock },
    { path: "A long name with spaces.txt", data: bytes("long"), mtime: clock },
    { path: "Misc", dir: true },
    { path: "Misc/README.TXT", data: bytes("x".repeat(70000)), mtime: clock },
    { path: "Misc/empty.bin", data: new Uint8Array(0), mtime: clock },
  ];
  const got = new Map(readImage(buildImage(files)).map((e) => [e.path, e]));
  for (const f of files) {
    const e = got.get(f.path);
    assert.ok(e, `${f.path} is on the card`);
    assert.equal(!!e.dir, !!f.dir, f.path);
    if (!f.dir) assert.equal(text(e.data), text(f.data), f.path);
  }
  assert.equal(got.size, files.length);
});

test("a name the phone writes back in capitals is the same file, not a deletion", async () => {
  const root = new MemDir();
  const misc = await root.getDirectoryHandle("Misc", { create: true });
  await (await root.getFileHandle("photo.jpg", { create: true })).createWritable()
    .then(async (w) => { await w.write(bytes("old")); await w.close(); });
  await (await misc.getFileHandle("note.txt", { create: true })).createWritable()
    .then(async (w) => { await w.write(bytes("note")); await w.close(); });
  const sync = new CardSync({ dir: root });
  await sync.initialImage();

  // the phone rewrote photo.jpg without the lower-case flags, and made a new
  // file in Misc, which it also names in capitals
  const image = buildImage([
    { path: "PHOTO.JPG", data: bytes("new"), mtime: clock },
    { path: "MISC", dir: true },
    { path: "MISC/NOTE.TXT", data: bytes("note"), mtime: clock },
    { path: "MISC/NEW.TXT", data: bytes("fresh"), mtime: clock },
  ]);
  await sync.pull(image);

  assert.deepEqual([...root.kids.keys()].sort(), ["Misc", "photo.jpg"]);
  assert.equal(text(root.kids.get("photo.jpg").data), "new");
  assert.deepEqual([...misc.kids.keys()].sort(), ["NEW.TXT", "note.txt"]);
  assert.equal(text(misc.kids.get("NEW.TXT").data), "fresh");
});

test("a file deleted on the phone is deleted in the folder", async () => {
  const root = new MemDir();
  for (const n of ["keep.txt", "gone.txt"]) {
    const w = await (await root.getFileHandle(n, { create: true })).createWritable();
    await w.write(bytes(n));
    await w.close();
  }
  const sync = new CardSync({ dir: root });
  await sync.initialImage();
  await sync.pull(buildImage([{ path: "KEEP.TXT", data: bytes("keep.txt"), mtime: clock }]));
  assert.deepEqual([...root.kids.keys()], ["keep.txt"]);
});

const put = async (dir, name, s) => {
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await w.write(bytes(s));
  await w.close();
};

test("a name outside the BMP (an emoji) keeps its surrogate pair", () => {
  const files = [{ path: "photo 📷.jpg", data: bytes("x"), mtime: clock }];
  assert.deepEqual(readImage(buildImage(files)).map((e) => e.path), ["photo 📷.jpg"]);
});

test("names that differ only in case: the first goes on the card, the other stays on the disk", async () => {
  const root = new MemDir();
  await put(root, "a.txt", "lower");
  await put(root, "A.TXT", "upper");
  const sync = new CardSync({ dir: root });
  const got = readImage(await sync.initialImage());
  assert.deepEqual(got.map((e) => [e.path, text(e.data)]), [["a.txt", "lower"]]);
  // the phone's edit goes to the file the card holds, the twin is untouched
  await sync.pull(buildImage([{ path: "a.txt", data: bytes("edited"), mtime: clock }]));
  assert.equal(text(root.kids.get("a.txt").data), "edited");
  assert.equal(text(root.kids.get("A.TXT").data), "upper");
});

// a FAT16 image's first FAT and its data area, as buildImage lays them out
const layout = (img) => {
  const dv = new DataView(img.buffer);
  const bs = dv.getUint32(446 + 8, true) * 512;
  const fat = bs + dv.getUint16(bs + 14, true) * 512;
  return { dv, fat, root: fat + 2 * dv.getUint16(bs + 22, true) * 512 };
};

test("a broken cluster chain is an error, not a file cut short", async () => {
  const csize = 2048 * 4;
  const img = buildImage([{ path: "big.bin", data: new Uint8Array(3 * csize), mtime: clock }]);
  const { dv, fat, root } = layout(img);
  // the root's entries: the label, then big.bin
  const first = dv.getUint16(root + 32 + 26, true);
  dv.setUint16(fat + first * 2, 0xffff, true);      // the chain ends after one cluster
  assert.throws(() => readImage(img), /cluster/);
  dv.setUint16(fat + first * 2, first, true);       // the chain loops
  assert.throws(() => readImage(img), /loops/);

  // pull throws too (the page tries again), and the folder is untouched
  const dir = new MemDir();
  await put(dir, "big.bin", "on the disk");
  const sync = new CardSync({ dir });
  await sync.initialImage();
  await assert.rejects(sync.pull(img));
  assert.equal(text(dir.kids.get("big.bin").data), "on the disk");
});

test("an image cut short is an error, and the folder is untouched", async () => {
  // R3-01: a run's card.img after one 8 MiB piece of Refresh contents' image
  const root = new MemDir();
  for (let i = 0; i < 12; i++) await put(root, `photo${String(i).padStart(2, "0")}.jpg`, String(i).repeat(1 << 20));
  const music = await root.getDirectoryHandle("Music", { create: true });
  for (let i = 0; i < 3; i++) await put(music, `song${i}.mp3`, String(i).repeat(512 << 10));
  const sync = new CardSync({ dir: root });
  const img = await sync.rebuild();
  assert.ok(img.length > 8 << 20);
  assert.throws(() => readImage(img.slice(0, 8 << 20)), /cut short/);
  await assert.rejects(sync.pull(img.slice(0, 8 << 20)), /cut short/);
  assert.equal(text(root.kids.get("photo11.jpg").data), "11".repeat(1 << 20));
  assert.equal(text(music.kids.get("song2.mp3").data), "2".repeat(512 << 10));
  assert.equal(await sync.pull(img), 0);
});

test("a conflict copy is written once, and never over a file on the disk", async () => {
  const root = new MemDir();
  await put(root, "n.txt", "base");
  await put(root, "n~phone.txt", "the user's own");
  const sync = new CardSync({ dir: root });
  await sync.initialImage();
  await put(root, "n.txt", "edited on the disk");
  const img = buildImage([
    { path: "n.txt", data: bytes("edited on the phone"), mtime: clock },
    { path: "n~phone.txt", data: bytes("the user's own"), mtime: clock },
  ]);
  await sync.pull(img);
  await sync.pull(img);
  assert.equal(text(root.kids.get("n~phone.txt").data), "the user's own");
  assert.equal(text(root.kids.get("n~phone2.txt").data), "edited on the phone");
  assert.equal(root.kids.has("n~phone3.txt"), false);
});

test("a folder read that fails keeps the last agreed state: the phone's edit and deletion still apply", async () => {
  const root = new MemDir();
  await put(root, "a.txt", "host a");
  await put(root, "b.txt", "host b");
  await put(root, "c.txt", "host c");
  const sync = new CardSync({ dir: root });
  const agreed = await sync.initialImage();
  await sync.pull(agreed);

  // the rebuild's folder read fails: the folder lists, but the first file's
  // contents cannot be read
  const a = root.kids.get("a.txt");
  a.getFile = async () => {
    const f = await MemFileHandle.prototype.getFile.call(a);
    return { size: f.size, lastModified: f.lastModified, arrayBuffer: async () => { throw err("NotReadableError"); } };
  };
  await assert.rejects(sync.rebuild(), /NotReadableError/);
  delete a.getFile;

  // the phone still holds the agreed card: it edits a.txt and deletes b.txt
  await sync.pull(buildImage([
    { path: "a.txt", data: bytes("phone edit"), mtime: clock },
    { path: "c.txt", data: bytes("host c"), mtime: clock },
  ]));
  assert.deepEqual([...root.kids.keys()].sort(), ["a.txt", "c.txt"]);
  assert.equal(text(root.kids.get("a.txt").data), "phone edit");

  const card = readImage(await sync.rebuild());
  assert.deepEqual(card.map((e) => [e.path, text(e.data)]).sort(), [["a.txt", "phone edit"], ["c.txt", "host c"]]);
});

test("every card size is standard FAT16: at most 32 KiB clusters, at most 65,524 of them", () => {
  const MiB = 1024 * 1024;
  for (let mb = 64; mb <= 2048; mb *= 2) {
    // one file just too big for the size below
    const g = geometry([mb === 64 ? 1 : Math.floor((mb / 2) * MiB * 0.85)]);
    assert.equal(g.mb, mb);
    assert.ok(g.spc >= 4 && g.spc <= 64, `${mb} MB: ${g.spc} sectors per cluster`);
    assert.ok(g.clusters >= 4085 && g.clusters <= 65524, `${mb} MB: ${g.clusters} clusters`);
    assert.ok((g.clusters + 2) * 2 <= g.fatSz * 512, `${mb} MB: the FAT holds every cluster`);
    assert.ok(4 + 2 * g.fatSz + g.rootSecs + g.clusters * g.spc <= g.part, `${mb} MB: the clusters fit the partition`);
    assert.equal(g.sectors, mb * 2048);
  }
  assert.throws(() => geometry([2047 * MiB]), /does not fit on a 2 GB card/);
});

test("a stale long name in front of a reused 8.3 slot does not name it", () => {
  const img = buildImage([{ path: "Long name here.txt", data: bytes("old"), mtime: 1.7e12 }]);
  const dv = new DataView(img.buffer);
  const bs = 2048 * 512, fatSz = dv.getUint16(bs + 22, true);
  const root = bs + 4 * 512 + 2 * fatSz * 512;
  let sfnAt = -1;
  for (let o = root; img[o]; o += 32) if (img[o + 11] !== 0x0f && !(img[o + 11] & 0x08)) sfnAt = o;
  assert.deepEqual(readImage(img).map((f) => f.path), ["Long name here.txt"]);
  // a writer that marked only the 8.3 entry deleted, then took its slot for
  // NEW.TXT, leaves the long-name entries in front of it as they were
  "NEW     TXT".split("").forEach((c, i) => (img[sfnAt + i] = c.charCodeAt(0)));
  img[sfnAt + 12] = 0;
  assert.deepEqual(readImage(img).map((f) => [f.path, text(f.data)]), [["NEW.TXT", "old"]]);
});

test("a read-only folder makes the card, takes new files on a rebuild, and is never written", async () => {
  const root = new MemDir();
  await put(root, "a.txt", "host a");
  const misc = await root.getDirectoryHandle("Misc", { create: true });
  await put(misc, "b.txt", "host b");
  // a folder granted for reading only: anything that would write throws
  const refuse = async () => { throw err("NotAllowedError"); };
  const lock = (dir) => {
    dir.removeEntry = refuse;
    const getDir = dir.getDirectoryHandle.bind(dir), getFile = dir.getFileHandle.bind(dir);
    dir.getDirectoryHandle = async (n, o = {}) => (o.create && !dir.kids.has(n) ? refuse() : lock(await getDir(n)));
    dir.getFileHandle = async (n, o = {}) => {
      if (o.create && !dir.kids.has(n)) return refuse();
      const h = await getFile(n);
      h.createWritable = refuse;
      return h;
    };
    return dir;
  };
  lock(root);
  const sync = new CardSync({ dir: root, readOnly: true });
  const files = (img) => readImage(img).filter((e) => !e.dir).map((e) => [e.path, text(e.data)]).sort();
  assert.deepEqual(files(await sync.initialImage()), [["Misc/b.txt", "host b"], ["a.txt", "host a"]]);

  // the phone edits a.txt, deletes Misc/b.txt and makes a file of its own
  const phone = buildImage([
    { path: "a.txt", data: bytes("phone edit"), mtime: clock },
    { path: "Misc", dir: true },
    { path: "NEW.TXT", data: bytes("phone's"), mtime: clock },
  ]);
  await assert.rejects(sync.pull(phone), /read-only/);
  assert.deepEqual([...root.kids.keys()].sort(), ["Misc", "a.txt"]);
  assert.equal(text(root.kids.get("a.txt").data), "host a");
  assert.deepEqual([...misc.kids.keys()], ["b.txt"]);

  // a file added on the disk reaches the card; the phone's changes do not
  root.kids.set("added.txt", Object.assign(new MemFileHandle("added.txt"), { data: bytes("added") }));
  assert.deepEqual(files(await sync.rebuild()), [["Misc/b.txt", "host b"], ["a.txt", "host a"], ["added.txt", "added"]]);
});
