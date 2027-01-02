// The browser's back button or gesture closes what is open on top, rather than
// leaving the site. Everything that covers the page has one entry in the history.

const open = [];
let waiting = false, leaving = false; // about to go back, and on the way
const depth = () => history.state?.covers ?? 0;

const push = () => { while (depth() < open.length) history.pushState({ covers: depth() + 1 }, ""); };

/** Something now covers the page. close() may return false to stay open. Returns a function for when it has closed. */
export function covers(close) {
  const layer = { close };
  open.push(layer);
  if (!leaving) push();
  return () => {
    const at = open.indexOf(layer);
    if (at < 0) return;
    open.splice(at, 1);
    settle();
  };
}

// One thing often closes just before the next one opens, so wait for that first.
function settle() {
  if (waiting) return;
  waiting = true;
  setTimeout(() => {
    waiting = false;
    if (leaving || depth() <= open.length) return;
    leaving = true;
    history.go(open.length - depth());
  }, 60);
}

export function setupBack() {
  history.scrollRestoration = "manual"; // closing puts the page where it belongs
  addEventListener("popstate", async () => {
    if (leaving) { // our own step: keep what has opened since
      leaving = false;
      push();
      return settle();
    }
    while (open.length > depth()) {
      const layer = open.at(-1);
      if (await layer.close() === false) {
        return push();
      }
      const at = open.indexOf(layer);
      if (at >= 0) open.splice(at, 1);
    }
    if (depth() > open.length) settle(); // forward, to something that is closed by now
  });
  for (const dialog of document.querySelectorAll("dialog")) {
    let closed = null;
    new MutationObserver(() => {
      if (dialog.open && !closed) closed = covers(() => dialog.close());
      else if (!dialog.open && closed) { closed(); closed = null; }
    }).observe(dialog, { attributes: true, attributeFilter: ["open"] });
  }
  settle(); // a reload keeps the entries, but not what they were for
}
