"use strict";

const { spawn, fork } = require("node:child_process");

let stdout = "";
let stderr = "";

const child = spawn(process.execPath, ["child.js"], { stdio: ["pipe", "pipe", "pipe"] });
child.stdout.on("data", (data) => {
  stdout += data.toString();
});
child.stderr.on("data", (data) => {
  stderr += data.toString();
});
child.stdin.write("ping\n");
child.stdin.end();
child.on("exit", (code, signal) => {
  groundhog.check("child stdout arrived before exit", stdout.includes("got:ping"), { stdout });
  groundhog.check("child stderr arrived before exit", stderr.includes("err-line"), { stderr });
  groundhog.check("child exit code", code === 0 && signal === null, { code, signal });

  const forked = fork("ipc-child.js");
  forked.on("message", (message) => {
    groundhog.check("ipc reply", message === "reply:world", { message });
    forked.kill();
  });
  forked.on("exit", (code, signal) => {
    groundhog.check("killed child reports its signal", code === null && signal === "SIGTERM", { code, signal });
  });
  forked.send({ hello: "world" });
});
