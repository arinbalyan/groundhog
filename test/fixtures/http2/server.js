const http2 = require("node:http2");

const server = http2.createServer((request, response) => {
  if (request.url === "/hello") {
    response.setHeader("content-type", "text/plain");
    response.end(`h2:${request.method}:${request.url}`);
    return;
  }
  if (request.url === "/echo") {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ method: request.method, body }));
    });
    return;
  }
  response.statusCode = 404;
  response.end("missing");
});
server.listen(4700);
