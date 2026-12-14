const http2 = require("node:http2");

function request(client, headers, body) {
  return new Promise((resolve, reject) => {
    const stream = client.request(headers);
    let data = "";
    let responseHeaders;
    stream.on("response", (received) => (responseHeaders = received));
    stream.on("data", (chunk) => (data += chunk));
    stream.on("end", () => resolve({ headers: responseHeaders, body: data }));
    stream.on("error", reject);
    if (body) stream.write(body);
    stream.end();
  });
}

async function main() {
  const client = http2.connect("http://server:4700");
  const hello = await request(client, { ":path": "/hello", ":method": "GET" });
  groundhog.check("http2 status", hello.headers[":status"] === 200);
  groundhog.check("http2 body", hello.body === "h2:GET:/hello");

  const echo = await request(
    client,
    { ":path": "/echo", ":method": "POST", "content-type": "text/plain" },
    "payload",
  );
  groundhog.check("http2 post", JSON.parse(echo.body).body === "payload");

  const missing = await request(client, { ":path": "/nope", ":method": "GET" });
  groundhog.check("http2 404", missing.headers[":status"] === 404 && missing.body === "missing");

  client.close();
  process.exit(0);
}

main();
