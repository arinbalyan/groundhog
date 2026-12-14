const fs = require("node:fs");

const file = "watched.log";
fs.writeFileSync(file, "a");

let changes = 0;
const watcher = fs.watch(file, (eventType, filename) => {
  changes += 1;
  groundhog.check("watch reports the watched file", filename === "watched.log");
  groundhog.check("watch reports a change", eventType === "change");
  if (changes === 2) {
    watcher.close();
    process.exit(0);
  }
});

setTimeout(() => fs.writeFileSync(file, "bb"), 100);
setTimeout(() => fs.writeFileSync(file, "ccc"), 200);
setTimeout(() => {
  groundhog.check("watch delivered two changes", false);
  process.exit(1);
}, 1000);
