/** Drivers: teammates come from the roster (none by default). Add them on the teammates page and return their ids. */
export async function seedRoster(page: any, origin: string, query: string, names: readonly string[]): Promise<string[]> {
  await page.goto(`${origin}/teammates?${query}`); await page.locator(".msc-mates-page").waitFor({ timeout: 90_000 });
  for (const name of names) {
    if (!await page.locator("#mate-new-name").isVisible()) {
      // The pane's own back button only: the single-column teacher pane has no back arrow any more (it returns via the menu).
      const back = page.locator(".msc-mates-pane > .msc-mates-back");
      if (await back.isVisible()) await back.click();
      await page.locator(".msc-mates-new-mate").click();
    }
    await page.locator("#mate-new-name").fill(name); await page.locator(".msc-mates-add-form button[type=submit]").click();
    await page.locator(".msc-mates-pill strong", { hasText: name }).waitFor();
  }
  return page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find(key => key.endsWith(":teammates-roster-v1"))!)!).members.map((member: { id: string }) => member.id));
}
