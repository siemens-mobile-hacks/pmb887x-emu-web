// Unpacks one preset's .zst off the page's thread (unzstd in fullflashes.js).
import { decompress } from "./fzstd.js";

self.onmessage = ({ data }) => {
  try {
    const out = decompress(data);
    self.postMessage(out, [out.buffer]);
  } catch (e) {
    self.postMessage({ error: String(e?.message ?? e) });
  }
};
