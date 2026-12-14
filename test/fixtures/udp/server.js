const dgram = require("node:dgram");

const server = dgram.createSocket("udp4");
server.on("message", (message, remote) => {
  groundhog.check("server received ping", message.toString() === "ping");
  server.send(Buffer.from("pong"), remote.port, remote.address);
});
server.bind(4300, () => groundhog.check("server bound", server.address().port === 4300));
