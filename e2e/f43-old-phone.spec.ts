import { expect, test } from "@playwright/test";

test("says what to do instead of staying white when the phone's web view is too old", async ({ page }) => {
  await page.route(/\/assets\/index-[^/]*\.js$|\/src\/main\.tsx$/, (route) => route.fulfill({ contentType: "text/javascript", body: "this is newer than the phone" }));
  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("Android System WebView");
  await expect(page.getByRole("alert")).toContainText("Nothing you saved is lost");

  await page.unroute(/\/assets\/index-[^/]*\.js$|\/src\/main\.tsx$/);
  await page.reload();
  await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
  await expect(page.getByText("Daybook could not start")).toHaveCount(0);
});
