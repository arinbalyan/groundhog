"use strict";
// A tiny durable key-value server. Writes go to an append-only log; the
// durability contract is "an OK means the write survives a crash".
//
// The seeded bug: under buggify("ack-before-fsync") the server acknowledges a
// SET without fsync, so a crash can silently lose an acknowledged write.

const fs = require("fs");
const net = require("net");
const { buggify } = require("@arinbalyan/groundhog-sdk-node");

const PORT = Number(process.env.KV_PORT || 4000);
const LOG = process.env.KV_LOG || "data.log";
const store = new Map();
let logFd = -1;

function parseRecord(line) {
  if (line.startsWith("S ")) {
    const rest = line.slice(2);
    const space = rest.indexOf(" ");
    return { op: "set", key: rest.slice(0, space), value: rest.slice(space + 1) };
  }
  if (line.startsWith("D ")) return { op: "del", key: line.slice(2) };
  return null;
}

function replay() {
  let text = "";
  try {
    text = fs.readFileSync(LOG, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  for (const line of text.split("\n")) {
    const record = parseRecord(line);
    if (!record) continue;
    if (record.op === "set") store.set(record.key, record.value);
    else store.delete(record.key);
  }
}

function handle(line) {
  if (line.startsWith("SET ")) {
    const rest = line.slice(4);
    const space = rest.indexOf(" ");
    const key = rest.slice(0, space);
    const value = rest.slice(space + 1);
    fs.writeSync(logFd, `S ${key} ${value}\n`);
    if (buggify("ack-before-fsync", 0.5)) {
      // BUG: acknowledged, but not durable.
    } else {
      fs.fsyncSync(logFd);
    }
    store.set(key, value);
    return "OK\n";
  }
  if (line.startsWith("GET ")) {
    const key = line.slice(4);
    return store.has(key) ? `VALUE ${store.get(key)}\n` : "NIL\n";
  }
  if (line.startsWith("DEL ")) {
    const key = line.slice(4);
    fs.writeSync(logFd, `D ${key}\n`);
    fs.fsyncSync(logFd);
    store.delete(key);
    return "OK\n";
  }
  if (line === "STATS") return `SIZE ${store.size}\n`;
  if (line === "SHUTDOWN") return "OK\n";
  return "ERR unknown command\n";
}

function main() {
  replay();
  logFd = fs.openSync(LOG, "a");
  const server = net.createServer((socket) => {
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        const response = handle(line);
        socket.write(response);
        if (line === "SHUTDOWN") process.exit(0);
      }
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      if (process.env.KV_EXIT_ON_CLOSE) process.exit(0);
    });
  });
  server.listen(PORT);
}

main();
