// The core worker: owns the database and does all reading, indexing and searching,
// so that the page never freezes. Stockfish runs in a worker of its own, which the
// page starts for us: not every browser lets a worker start another one.

import { openDatabase } from "./core/db.js";
import { createService } from "./core/service.js";

const LOCK = "chess-archive-sync";

/** Do work while no other tab does. Resolves to false if one is busy. */
const exclusively = (work) => (navigator.locks
  ? navigator.locks.request(LOCK, { ifAvailable: true }, (lock) => (lock ? work().then(() => true) : false))
  : work());

// Engines by number, each with the methods of a Worker. See the other end in ui/core.js.
const engines = new Map();
let lastEngine = 0;

function createEngine() {
  const number = ++lastEngine;
  const tell = (action, line) => self.postMessage({ engine: number, action, line });
  const engine = {
    postMessage: (line) => tell("send", line),
    terminate: () => {
      engines.delete(number);
      tell("terminate");
    },
  };
  engines.set(number, engine);
  tell("start");
  return engine;
}

async function start() {
  // Tell other tabs about changes, and forget our copy of the games after theirs.
  const others = new BroadcastChannel("chess-archive");
  const service = createService({
    db: await openDatabase(), exclusively, createEngine,
    onChange: (profile) => others.postMessage(profile),
  });
  others.onmessage = ({ data }) => service.archive.forget(data);
  return service.methods;
}

let methods = null;
self.onmessage = async ({ data }) => {
  if (data.engine) { // an answer from Stockfish, or its failure
    const engine = engines.get(data.engine);
    if (data.failed) engine?.onerror({ message: data.failed });
    else engine?.onmessage({ data: data.line });
    return;
  }
  const { id, method, args } = data;
  try {
    if (method === "start") methods = start();
    const known = await methods;
    if ((method === "liveEvaluation" || method === "exploreEvaluation") && data.stream) {
      args.push((partial) => self.postMessage({ id, partial }));
    }
    self.postMessage({ id, result: method === "start" ? null : await known[method](...args) });
  } catch (error) {
    self.postMessage({ id, error: error?.message || String(error) });
  }
};
