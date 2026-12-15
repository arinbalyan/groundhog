"use strict";

// Stays alive after replying: the parent kills it, and the exit event must
// report the signal.
process.on("message", (message) => {
  process.send(`reply:${message.hello}`);
});
