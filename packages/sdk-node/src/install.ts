import { installConsole } from "./shims/console";
import { installCrypto } from "./shims/crypto";
import { installChildProcess, installChildProcessSide } from "./shims/child-process";
import { installDgram } from "./shims/dgram";
import { installFetch } from "./shims/fetch";
import { installDns } from "./shims/dns";
import { installFs } from "./shims/fs";
import { installHttp } from "./shims/http";
import { installHttp2 } from "./shims/http2";
import { installMath } from "./shims/math";
import { installNet } from "./shims/net";
import { installProcess } from "./shims/process";
import { installTimers } from "./shims/timers";
import { installUnsupported } from "./shims/unsupported";

/** Replace every nondeterministic source with a channel to the simulation host. */
export function install(): void {
  installMath();
  installCrypto();
  installTimers();
  installNet();
  installChildProcess();
  installChildProcessSide();
  installDgram();
  installFetch();
  installHttp();
  installHttp2();
  installDns();
  installFs();
  installProcess();
  installConsole();
  installUnsupported();
}
