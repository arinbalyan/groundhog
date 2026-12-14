const http = require("node:http");

const server = http.createServer((request, response) => {
  if (request.url === "/redirect") {
    response.writeHead(302, { location: "/json" });
    response.end();
    return;
  }
  if (request.url === "/json") {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ ok: true, method: request.method }));
    return;
  }
  if (request.url === "/echo") {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      response.setHeader("content-type", "text/plain");
      response.end(`echo:${request.method}:${body}`);
    });
    return;
  }
  response.statusCode = 404;
  response.end("missing");
});
server.listen(4500);
