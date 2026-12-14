const dgram = require("node:dgram");

const client = dgram.createSocket("udp4");
client.on("message", (message) => {
  groundhog.check("client received pong", message.toString() === "pong");
  client.close(() => process.exit(0));
});
client.send(Buffer.from("ping"), 4300, "server", (error, bytes) => {
  groundhog.check("client sent datagram", !error && bytes === 4);
});
