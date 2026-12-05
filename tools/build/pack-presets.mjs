// The presets as the server hands them out: every file the page's list names
// (PRESET_FULLFLASHES, site/features/fullflashes.js), taken from the
// fullflashes submodule and written zstd-compressed to <out>/<name>.<sha256
// start>.zst (packedName: the name changes with the file, so the server can
// let caches keep it for good).
//   node tools/build/pack-presets.mjs <out> <src> <cache>
// bundle-dist.sh runs it. Compressing all of them takes minutes, so each
// .zst is made once and kept in <cache> under the SHA-256 of the file it packs;
// later bundles copy it with its mtime, and an rsync of dist/ leaves it be.
// A source file that is not the one the list pins stops the bundle: the
// page would drop every download of it. A .zst of another size than the
// list's zsize (another zstd version made it) is only said, since the page
// uses zsize for what it shows before the download, not to check it.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { PRESET_FULLFLASHES, packedName } from "../../site/features/fullflashes.js";

const [out, src, cache] = process.argv.slice(2);
if (!out || !src || !cache) {
  console.error("usage: pack-presets.mjs <out> <src> <cache>");
  process.exit(2);
}
const fail = (msg) => { console.error(`pack-presets: ${msg}`); process.exit(1); };

async function sha256(file) {
  const h = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) h.update(chunk);
  return h.digest("hex");
}

fs.mkdirSync(out, { recursive: true });
fs.mkdirSync(cache, { recursive: true });
let off = 0;
for (const p of PRESET_FULLFLASHES) {
  for (const f of p.files) {
    const from = path.join(src, f.name);
    if (!fs.existsSync(from)) {
      fail(`${from} missing — git submodule update --init platforms/web/fullflashes`);
    }
    if (fs.statSync(from).size !== f.size || await sha256(from) !== f.sha256) {
      fail(`${from} is not the file the list pins (${p.id}: ${f.size} bytes, sha256 ${f.sha256})`);
    }
    const zst = path.join(cache, `${f.sha256}.zst`);
    if (!fs.existsSync(zst)) {
      console.log(`pack-presets: compressing ${f.name}`);
      const tmp = `${zst}.tmp`;
      const r = spawnSync("zstd", ["-q", "-f", "-19", "-T0", "-o", tmp, from], { stdio: "inherit" });
      if (r.error || r.status !== 0) fail(`zstd failed on ${from}${r.error ? `: ${r.error.message}` : ""}`);
      fs.renameSync(tmp, zst);
    }
    const st = fs.statSync(zst);
    const to = path.join(out, packedName(f));
    fs.copyFileSync(zst, to);
    fs.utimesSync(to, st.atime, st.mtime);
    if (st.size !== f.zsize) {
      off++;
      console.log(`pack-presets: ${f.name}.zst is ${st.size} bytes, the list says zsize ${f.zsize}`);
    }
  }
}
if (off) console.log(`pack-presets: ${off} zsize(s) differ from the files: update them in site/features/fullflashes.js and raise PRESETS_REVISION`);
