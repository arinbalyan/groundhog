const { execSync, spawnSync } = require("node:child_process");

const ok = spawnSync("node", ["child-script.js", "hello"], { encoding: "utf8" });
groundhog.check("spawnSync status", ok.status === 0);
groundhog.check("spawnSync stdout", ok.stdout.trim() === "child:hello");

const failed = spawnSync("node", ["child-script.js", "fail"]);
groundhog.check("spawnSync failure status", failed.status === 1);
groundhog.check("spawnSync failure stderr", String(failed.stderr).includes("child failing"));

const exec = execSync("node child-script.js exec", { encoding: "utf8" });
groundhog.check("execSync output", exec.trim() === "child:exec");

let threw = false;
try {
  execSync("node child-script.js fail");
} catch (error) {
  threw = true;
}
groundhog.check("execSync throws on failure", threw);

process.exit(0);
