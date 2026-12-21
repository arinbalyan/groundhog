"use strict";
// A journaling client. Before trusting an OK from the server it records the
// acknowledged value in its own fsynced journal, so after either process
// restarts it can verify that every acknowledged write is still readable.
//
// This is what turns the server's ack-before-fsync bug into a failing
// invariant instead of a silent data loss.

const fs = require("fs");
const net = require("net");
const { check } = require("@arinbalyan/groundhog-sdk-node");

const PORT = Number(process.env.KV_PORT || 4000);
const HOST = process.env.KV_HOST || "127.0.0.1";
const JOURNAL = process.env.KV_JOURNAL || "client-journal.log";
const OPS = Number(process.env.KV_OPS || 0);

const acked = new Map();
let socket = null;
let connected = false;
let buffer = "";
let waiting = [];
let journalFd = -1;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function loadJournal() {
  let text = "";
  try {
    text = fs.readFileSync(JOURNAL, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  for (const line of text.split("\n")) {
    if (!line) continue;
    const space = line.indexOf(" ");
    acked.set(line.slice(0, space), line.slice(space + 1));
  }
}

function journal(key, value) {
  fs.writeSync(journalFd, `${key} ${value}\n`);
  fs.fsyncSync(journalFd);
}

function attach(stream) {
  socket = stream;
  buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      const pending = waiting.shift();
      if (pending) pending.resolve(line);
    }
  });
  stream.on("error", () => {});
  stream.on("close", () => {
    connected = false;
    const pending = waiting;
    waiting = [];
    for (const item of pending) item.reject(new Error("disconnected"));
  });
}

function connect() {
  return new Promise((resolve) => {
    const stream = net.connect({ host: HOST, port: PORT });
    attach(stream);
    stream.once("connect", () => {
      connected = true;
      resolve(true);
    });
    stream.once("error", () => resolve(false));
  });
}

async function ensureConnected() {
  while (!connected) {
    const ok = await connect();
    if (!ok) await sleep(25);
  }
}

function request(line) {
  return new Promise((resolve, reject) => {
    if (!connected) {
      reject(new Error("offline"));
      return;
    }
    waiting.push({ resolve, reject });
    socket.write(`${line}\n`);
  });
}

async function verifyAcked() {
  const sample = [...acked.entries()].slice(-5);
  for (const [key, value] of sample) {
    try {
      const response = await request(`GET ${key}`);
      check("acknowledged value survives restart", response === `VALUE ${value}`, {
        key,
        expected: value,
        got: response,
      });
    } catch {
      return;
    }
  }
}

async function main() {
  loadJournal();
  journalFd = fs.openSync(JOURNAL, "a");
  let counter = 0;
  for (;;) {
    await ensureConnected();
    await verifyAcked();
    try {
      const key = `k${counter % 4}`;
      const value = `v${counter}`;
      const response = await request(`SET ${key} ${value}`);
      if (response === "OK") {
        journal(key, value);
        acked.set(key, value);
      }
      counter++;
    } catch {
      // disconnected; the loop reconnects and verifies again
    }
    await sleep(2);
    if (OPS > 0 && counter >= OPS) {
      // Bounded mode for the passing scenario: stop once the workload is done.
      try {
        await request("SHUTDOWN");
      } catch {
        // already gone
      }
      await sleep(5);
      process.exit(0);
    }
  }
}

main();
