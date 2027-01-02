// How many reviews are due: on the Train tab, and on the icon of the installed app where
// the system allows it. Chrome on Android doesn't, and an iPhone asks for permission first.
import { $, guard } from "./dom.js";
import { apple, installed } from "./install.js";

const able = "setAppBadge" in navigator;
let due = 0;

const wanted = () => able && installed() && (apple ? localStorage.getItem("badge") === "on" && globalThis.Notification?.permission === "granted" : localStorage.getItem("badge") !== "off");

function draw() {
  const tag = $("train-due");
  tag.hidden = !due;
  tag.textContent = due > 99 ? "99+" : due;
  tag.setAttribute("aria-label", `, ${due} due`);
  if (able) (wanted() && due ? navigator.setAppBadge(due) : navigator.clearAppBadge()).catch(() => {});
}

export function showDue(count) {
  due = count;
  draw();
}

export function setupDue() {
  $("badge-choice").hidden = !able || !installed();
  $("badge").checked = wanted();
  $("badge").addEventListener("change", guard(async () => {
    const on = $("badge").checked;
    localStorage.setItem("badge", on ? "on" : "off");
    if (on && apple && await Notification.requestPermission() !== "granted") {
      $("badge").checked = false;
      localStorage.setItem("badge", "off");
      throw new Error("The iPhone only shows a number on the icon if notifications are allowed. This app never sends any.");
    }
    draw();
  }));
}
