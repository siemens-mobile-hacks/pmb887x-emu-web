// A phone over adb, for the node tools (tools/platform/android-smoke.mjs,
// tools/platform/page-proto-check.mjs --adb). The adb server may run on another
// machine: ADB_SERVER_SOCKET=tcp:<host>:<port> names it, as for adb itself
// (doc/native/android.md § 7: the Docker host's, tcp:172.17.0.1:5037). Services on
// the phone (a DevTools socket, a port qemu listens on) are opened through
// that server with adb's smart-socket protocol, so nothing listens on the
// server's machine and no `adb forward` is left behind.
//   ADB     the adb binary (default build/android-sdk/platform-tools/adb, else adb)
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { BUILD } from "./build-dirs.mjs";

export const ADB = process.env.ADB
  || [path.join(BUILD, "android-sdk", "platform-tools", "adb")].find((f) => fs.existsSync(f))
  || "adb";

export function adbServer() {
  const m = /^tcp:(?:([^:]+):)?(\d+)$/.exec(process.env.ADB_SERVER_SOCKET ?? "");
  return m ? { host: m[1] ?? "127.0.0.1", port: Number(m[2]) } : { host: "127.0.0.1", port: 5037 };
}

// The serials adb lists as ready ("device")
export function adbDevices() {
  const r = spawnSync(ADB, ["devices"], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`adb devices: ${(r.stderr || r.error?.message || "").trim()}`);
  return r.stdout.split("\n").slice(1).map((l) => l.split("\t")).filter((f) => f[1] === "device").map((f) => f[0]);
}

// One device's adb: run(args) -> { status, stdout, stderr }, sh(cmd) its
// shell's stdout trimmed, spawn(args) a child process.
export function adbFor(serial) {
  const pre = serial ? ["-s", serial] : [];
  const run = (args, opts = {}) => spawnSync(ADB, [...pre, ...args], { encoding: "utf8", maxBuffer: 64 << 20, ...opts });
  return {
    serial,
    run,
    sh: (cmd) => (run(["shell", cmd]).stdout ?? "").trim(),
    spawn: (args, opts = {}) => spawn(ADB, [...pre, ...args], opts),
    open: (service) => adbOpen(service, serial),
    tunnel: (service) => adbTunnel(service, serial),
  };
}

const request = (sock, payload) => sock.write(payload.length.toString(16).padStart(4, "0") + payload);

// A socket to `service` on the phone (tcp:<port>, localabstract:<name>, ...),
// once adbd has opened it; the bytes after its two OKAYs are the service's.
export function adbOpen(service, serial) {
  const { host, port } = adbServer();
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, host);
    let buf = Buffer.alloc(0), okays = 0;
    const onData = (d) => {
      buf = Buffer.concat([buf, d]);
      while (okays < 2 && buf.length >= 4) {
        const status = buf.subarray(0, 4).toString("latin1");
        if (status !== "OKAY") {
          sock.destroy();
          return reject(new Error(status === "FAIL" ? `adb: ${buf.subarray(8).toString()}` : `adb: unexpected ${JSON.stringify(status)}`));
        }
        buf = buf.subarray(4);
        if (++okays === 1) request(sock, service);
      }
      if (okays === 2) {
        sock.off("data", onData);
        sock.off("error", reject);
        sock.pause();
        if (buf.length) sock.unshift(buf);
        resolve(sock);
      }
    };
    sock.on("data", onData);
    sock.on("error", reject);
    // a service that refuses closes the socket after the first OKAY
    sock.on("close", () => reject(new Error(`adb: ${service} closed`)));
    sock.on("connect", () => request(sock, serial ? `host:transport:${serial}` : "host:transport-any"));
  });
}

// A listener on 127.0.0.1 here whose every connection is piped to `service`
// on the phone: { port, close() }
export async function adbTunnel(service, serial) {
  const conns = new Set();
  const server = net.createServer(async (c) => {
    conns.add(c);
    c.on("close", () => conns.delete(c));
    c.on("error", () => {});
    try {
      const s = await adbOpen(service, serial);
      conns.add(s);
      s.on("close", () => { conns.delete(s); c.destroy(); });
      s.on("error", () => c.destroy());
      c.on("close", () => s.destroy());
      c.pipe(s);
      s.pipe(c);
      s.resume();
    } catch {
      c.destroy();
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    port: server.address().port,
    close: () => {
      for (const c of conns) c.destroy();
      return new Promise((r) => server.close(() => r()));
    },
  };
}
