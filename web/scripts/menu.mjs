/** On phones some header buttons are behind the menu button. Open it before pressing one of them. */
export async function openMenu(page, selector) {
  if (!["#show-import", "#show-backup", "#show-new"].includes(selector)) return;
  await page.locator(`${selector}:visible, #show-menu:visible`).first().waitFor();
  if (!await page.locator(selector).isVisible() && await page.locator("#show-menu").isVisible()) await page.locator("#show-menu").click();
}
