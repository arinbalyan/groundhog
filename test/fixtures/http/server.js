const http = require("node:http");

const port = Number(process.env.PORT || 4100);
const server = http.createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => {
    body += chunk;
  });
  req.on("end", () => {
    if (req.url === "/shutdown") {
      res.end("bye");
      server.close(() => process.exit(0));
      return;
    }
    res.setHeader("x-method", req.method);
    res.end(`echo:${body}`);
  });
});

server.listen(port, () => {
  console.log(`http fixture listening on ${port}`);
});
