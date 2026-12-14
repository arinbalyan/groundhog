const http = require("node:http");

const server = http.createServer((_req, res) => {
  res.end("ok");
});

server.listen(0, "127.0.0.1", () => {
  const { port } = server.address();
  http.get({ host: "127.0.0.1", port, path: "/" }, (res) => {
    let body = "";
    res.on("data", (chunk) => {
      body += chunk;
    });
    res.on("end", () => {
      groundhog.check("loopback http", res.statusCode === 200 && body === "ok", { status: res.statusCode, body });
      server.close(() => process.exit(0));
    });
  });
});
