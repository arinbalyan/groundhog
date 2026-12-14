const fs = require("node:fs");

function main() {
  let watchError;
  try {
    fs.watch(".");
  } catch (error) {
    watchError = error;
  }
  groundhog.check("fs.watch is blocked", Boolean(watchError) && watchError.code === "GROUNDHOG_UNSUPPORTED", {
    code: watchError && watchError.code,
  });

  fs.mkdirSync("work", { recursive: true });
  const payload = Buffer.concat(Array.from({ length: 100 }, (_, index) => Buffer.from(`line-${index}\n`)));

  const write = fs.createWriteStream("work/blob.bin");
  write.end(payload, () => {
    const read = fs.createReadStream("work/blob.bin", { start: 5, end: 20 });
    const parts = [];
    read.on("data", (chunk) => parts.push(chunk));
    read.on("end", () => {
      const slice = Buffer.concat(parts).toString();
      groundhog.check("stream slice", slice === payload.subarray(5, 21).toString(), { slice });

      fs.cpSync("work", "copy", { recursive: true });
      groundhog.check("cp copied the tree", fs.readFileSync("copy/blob.bin").equals(payload));

      const dirents = fs.readdirSync("copy", { withFileTypes: true });
      groundhog.check("readdir dirent", dirents.length === 1 && dirents[0].isFile() && dirents[0].name === "blob.bin", {
        names: dirents.map((entry) => `${entry.name}:${entry.isFile()}`),
      });

      fs.rmSync("copy", { recursive: true, force: true });
      groundhog.check("rm removed the tree", !fs.existsSync("copy"));
      fs.rmSync("work", { recursive: true, force: true });
      process.exit(0);
    });
  });
}

main();
