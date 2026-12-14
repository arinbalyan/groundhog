const http = require("node:http");

const port = Number(process.env.PORT || 4100);
const host = process.env.HOST || "server";

function request(path, method, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, path, method }, (res) => {
      let data = "";
      res.on("data", (chunk) => {
        data += chunk;
      });
      res.on("end", () => resolve({ status: res.statusCode, body: data }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

async function main() {
  const first = await request("/hello", "POST", "payload");
  groundhog.check("http status", first.status === 200, first);
  groundhog.check("http echo", first.body === "echo:payload", first);
  await request("/shutdown", "GET");
  process.exit(0);
}

main().catch((error) => {
  console.error(error && error.stack);
  globalThis.groundhog.check("http client completed", false, { message: String(error && error.stack) });
  process.exit(0);
});
