"use strict";

process.stdin.on("data", (data) => {
  process.stdout.write(`got:${data.toString().trim()}\n`);
  process.stderr.write("err-line\n");
  process.exit(0);
});
