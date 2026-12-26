import { expect, type Page } from "@playwright/test";
import { en } from "@/i18n/resources/en";
import { openPullRequestPanel } from "./workspace-tabs";

export async function openPrPane(page: Page): Promise<void> {
  await openPullRequestPanel(page);
}

export async function expectPrPaneTitle(page: Page, title: string): Promise<void> {
  await expect(page.getByTestId("pr-pane-title")).toContainText(title, { timeout: 15_000 });
}

export async function expectPrPaneState(
  page: Page,
  state: "open" | "merged" | "closed" | "draft",
): Promise<void> {
  await expect(page.getByTestId("pr-pane-state")).toHaveText(en.workspace.git.pr.states[state], {
    timeout: 15_000,
  });
}
