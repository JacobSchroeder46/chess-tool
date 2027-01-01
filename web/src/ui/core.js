// The page's side of the core worker: core("games", profile, ...) returns a promise.

const worker = new Worker(new URL("../worker.js", import.meta.url), { type: "module" });
const waiting = new Map();
let lastId = 0, broken = null;

// The core worker's Stockfish workers, by number. We start them and pass messages on.
const engineUrl = new URL(__ENGINE_PATH__, document.baseURI);
const engines = new Map();

function handleEngine({ engine: number, action, line }) {
  if (action === "start") {
    const engine = new Worker(engineUrl);
    engine.onmessage = ({ data }) => worker.postMessage({ engine: number, line: data });
    engine.onerror = (event) => worker.postMessage({ engine: number, failed: event.message || "it couldn't be loaded" });
    engines.set(number, engine);
  } else if (action === "send") {
    engines.get(number)?.postMessage(line);
  } else {
    engines.get(number)?.terminate();
    engines.delete(number);
  }
}

worker.onmessage = ({ data }) => {
  if (data.engine) return handleEngine(data);
  const { id, result, error } = data;
  if (data.partial) return waiting.get(id)?.progress?.(data.partial);
  const { resolve, reject } = waiting.get(id);
  waiting.delete(id);
  if (error === undefined) resolve(result); else reject(new Error(error));
};
worker.onerror = (event) => {
  broken = new Error(`The app couldn't start: ${event.message || "this browser may be too old"}. Reload the page to try again.`);
  for (const { reject } of waiting.values()) reject(broken);
  waiting.clear();
};

export function core(method, ...args) {
  return request(method, args);
}

export function liveSearch(position, progress) {
  return request("liveEvaluation", [position], progress);
}

export function exploreSearch(position, progress) {
  return request("exploreEvaluation", [position], progress);
}

function request(method, args, progress) {
  if (broken) return Promise.reject(broken);
  return new Promise((resolve, reject) => {
    const id = ++lastId;
    waiting.set(id, { resolve, reject, progress });
    worker.postMessage({ id, method, args, stream: Boolean(progress) });
  });
}

export const started = core("start");
started.catch(() => {}); // reported by the first call that needs it
