// The repository root and tools/, as absolute paths, wherever in tools/ the
// importing file lives.
import path from "node:path";
import { fileURLToPath } from "node:url";

export const TOOLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const ROOT = path.dirname(TOOLS);
