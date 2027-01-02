// The site on the home screen, and without a connection.
import { $ } from "./dom.js";

export const installed = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
// iPads call themselves Macs, but no Mac has a touch screen.
export const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

export function setupInstall() {
  const button = $("install");
  let offer = null;
  addEventListener("beforeinstallprompt", (event) => { // the browser would allow it: show our own button
    event.preventDefault();
    offer = event;
    button.hidden = false;
  });
  addEventListener("appinstalled", () => { button.hidden = true; });
  button.addEventListener("click", async () => {
    button.hidden = true; // an offer works once
    await offer?.prompt();
    offer = null;
  });
  $("install-help").hidden = installed() || apple;
  $("install-apple").hidden = installed() || !apple;
  if (!import.meta.env.PROD || !navigator.serviceWorker) return;
  const ready = () => { $("offline-state").textContent = "Ready to use without a connection. Only getting new games needs one."; };
  const register = async () => {
    try {
      await navigator.serviceWorker.register(new URL("./sw.js", document.baseURI));
      await navigator.serviceWorker.ready;
      ready();
    } catch (error) { console.warn("The site can’t be used offline in this browser.", error); }
  };
  // After everything the page needs now: this downloads the rest, about 1.5 MB.
  const later = () => setTimeout(register, 2500);
  if (document.readyState === "complete") later(); else addEventListener("load", later);
}
