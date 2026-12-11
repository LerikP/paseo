import { expect, test, type Page } from "../support/fixtures";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { pluginRequirements } from "../support/helpers/plugin-fixture";
import {
  openPrPane,
  expectPrPaneTitle,
  expectPrPaneState,
  expectPrPaneChecks,
  expectPrPaneActivity,
} from "../support/helpers/pr-pane";
import { gotoWorkspace } from "../support/helpers/launcher";
import {
  hasGithubAuth,
  createTempGithubRepo,
  type GhRepoFixture,
} from "../support/helpers/github-fixtures";
import {
  connectWorkspaceSetupClient,
  openProjectViaDaemon,
  type WorkspaceSetupDaemonClient,
} from "../support/helpers/workspace-setup";

const GITHUB_AUTH = hasGithubAuth();

async function withReviewWorkspace(
  page: Page,
  registration: string,
  exercise: () => Promise<void>,
) {
  const client = await connectNewWorkspaceDaemonClient();
  const temp = await realpath(await mkdtemp(path.join(tmpdir(), "paseo-review-panel-")));
  const checkout = path.join(temp, "checkout");
  const directory = path.join(temp, "plugin");
  const id = "pr-pane-review-fixture";
  try {
    await Promise.all([mkdir(directory), mkdir(checkout)]);
    await writeFile(
      path.join(directory, "paseo-plugin.json"),
      JSON.stringify({ id, requirements: pluginRequirements }),
    );
    await writeFile(
      path.join(directory, "index.server.ts"),
      `
      export default function contribute(server) {

        server.registerVcsProvider({
          detect(cwd) {return cwd === ${JSON.stringify(checkout)} ? {root:cwd,forge:${JSON.stringify(id)}} : null;},
          branches(){return [{name:"feature",committerDate:1,hasLocal:true,hasRemote:false}];},
          status(){return {branch:"feature",baseRef:"trunk",dirty:false};}
        });
        ${registration}
        return () => {};
      }
    `,
    );
    await client.patchDaemonConfig({ pluginsEnabled: true });
    expect((await client.installDirectoryPlugin(directory)).status).toBe("running");
    const result = await client.createWorkspace({ source: { kind: "directory", path: checkout } });
    if (!result.workspace) throw new Error(result.error ?? "Workspace creation failed");
    await gotoWorkspace(page, result.workspace.id);
    await exercise();
  } finally {
    try {
      await client.removePlugin(id);
    } finally {
      await client.close();
      await rm(temp, { recursive: true, force: true });
    }
  }
}

test("uses a plugin review from draft to publication and auto-merge", async ({ page }) => {
  await withReviewWorkspace(
    page,
    `
 let exists = false, draft = false, denyPublish = true, autoMergeEnabled = false;
        server.registerForge({
          supportsDraftCreation:true,
          createPullRequest(input){exists=true;draft=input.draft;return {number:42,url:"https://example.test/pr/42"};},
          getCurrentPullRequest(){return exists ? {number:42,title:"Plugin review",url:"https://example.test/pr/42",state:"open",
            baseRefName:"trunk",headRefName:"feature",isDraft:draft,autoMergeEnabled,iterationId:draft?"one":"two",checks:draft?null:[]} : null;},
          publish(){if(denyPublish){denyPublish=false;throw new Error("Publication refused by the service");} draft=false;},
          enableAutoMerge(){autoMergeEnabled=true;},
          disableAutoMerge(){throw new Error("Cancellation refused by the service");},
          listThreads(){return {threads:[{threadId:"first",resolved:false,iterationId:"one",anchor:{path:"src/lib.ts",side:"base",startLine:2,endLine:3},
            comment:{id:"initial",author:"Reviewer",body:"Read-only discussion",createdAt:1},replies:[]}],nextCursor:null};}
        });
`,
    async () => {
      await page.getByTestId("workspace-new-tab-button").filter({ visible: true }).first().click();
      await page
        .getByTestId("workspace-new-tab-menu-pull-request")
        .filter({ visible: true })
        .first()
        .click();
      await page.getByRole("button", { name: "Create draft", exact: true }).click();
      await expectPrPaneState(page, "draft");
      await expect(page.getByText("Checks unavailable", { exact: true })).toBeVisible();
      await expect(page.getByText("Read-only discussion", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Reply", exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Resolve thread", exact: true })).toHaveCount(
        0,
      );
      const publish = page.getByRole("button", { name: "Publish for review", exact: true });
      await publish.click();
      await expect(
        page.getByText("Publication refused by the service", { exact: true }),
      ).toBeVisible();
      await expectPrPaneState(page, "draft");
      await publish.click();
      await expectPrPaneState(page, "open");
      await expect(publish).toHaveCount(0);
      await expect(page.getByText("No checks", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: /^Merge now/ })).toHaveCount(0);
      await page.getByRole("button", { name: "Enable auto-merge", exact: true }).click();
      await expect(page.getByText("Auto-merge enabled", { exact: true })).toBeVisible();
      await expectPrPaneState(page, "open");
      await page.getByRole("button", { name: "Disable auto-merge", exact: true }).click();
      await expect(
        page.getByText("Cancellation refused by the service", { exact: true }),
      ).toBeVisible();
    },
  );
});

test("uses a plugin review to inspect checks, discuss an older iteration and merge", async ({
  page,
}) => {
  await withReviewWorkspace(
    page,
    `
    let merged = false, resolved = false, refuseReply = true;
    const replies = [], comments = [];
    const check = {name:"Lint result",status:"failure",checkRunId:7,url:"https://example.test/check/7"};
    server.registerForge({
      getCurrentPullRequest(){return {number:42,title:"Discussion review",url:"https://example.test/pr/42",
        state:merged?"merged":"open",baseRefName:"trunk",headRefName:"feature",iterationId:"two",checks:[check],reviewDecision:"changes_requested",mergeable:"MERGEABLE"};},
      getCheckDetails(){return {checkRunId:7,name:check.name,output:{text:"Diagnostic from iteration two"}};},
      listThreads({cursor}){
        if(cursor) return {threads:comments,nextCursor:null};
        return {threads:[{threadId:"first",resolved,iterationId:"one",anchor:{path:"src/lib.ts",side:"base",startLine:2,endLine:3},
          comment:{id:"initial",author:"Reviewer",body:"Fix earlier code",createdAt:1},replies}],nextCursor:"next"};
      },
      reply({threadId,iterationId,body}){
        if(threadId !== "first" || iterationId !== "one") throw new Error("Wrong target");
        if(refuseReply) {refuseReply=false; throw new Error("Reply refused by the service");}
        replies.push({id:"reply",author:"Developer",body,createdAt:2});
      },
      resolve(){resolved=true;},
      comment({body}){comments.push({threadId:"general",resolved:false,comment:{id:"general",author:"Developer",body,createdAt:3},replies:[]});},
      mergeMethods:["rebase"],
      merge({method}){if(method !== "rebase") throw new Error("Wrong method"); merged=true;}
    });`,
    async () => {
      await openPrPane(page);
      await expectPrPaneTitle(page, "Discussion review");
      await expect(page.getByText("Requested changes", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Check details", exact: true }).click();
      await expect(page.getByText("Diagnostic from iteration two", { exact: true })).toBeVisible();
      await expect(page.getByText("src/lib.ts · base 2–3 · one", { exact: true })).toBeVisible();
      const reply = page.getByPlaceholder("Reply", { exact: true }).first();
      await reply.fill("Updated the old line");
      const submit = page.getByRole("button", { name: "Reply", exact: true }).first();
      await submit.click();
      await expect(page.getByText("Reply refused by the service", { exact: true })).toBeVisible();
      await expect(reply).toHaveValue("Updated the old line");
      await submit.click();
      await expect(page.getByText("Updated the old line", { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "Resolve thread", exact: true }).click();
      await expect(page.getByText("Resolved", { exact: true })).toBeVisible();
      await page.getByPlaceholder("Post comment", { exact: true }).fill("Independent comment");
      await page.getByRole("button", { name: "Post comment", exact: true }).click();
      await page.getByRole("button", { name: "Load more discussions", exact: true }).click();
      await expect(page.getByText("Independent comment", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: /^Merge now/ })).toHaveCount(1);
      await page.getByRole("button", { name: "Merge now (rebase)", exact: true }).click();
      await expectPrPaneState(page, "merged");
    },
  );
});

test.describe("PR pane", () => {
  test.describe.configure({ retries: 1 });

  let seedClient: WorkspaceSetupDaemonClient;
  let repoFixture: GhRepoFixture;
  const workspaceByTitle = new Map<string, string>();

  test.beforeAll(async () => {
    if (!GITHUB_AUTH) return;

    seedClient = await connectWorkspaceSetupClient();

    repoFixture = await createTempGithubRepo({
      category: "pr-pane",
      prs: [
        { title: "Review selected start ref", state: "open" },
        { title: "Merged feature branch", state: "merged" },
        { title: "Closed without merge", state: "closed" },
        { title: "Work in progress", state: "draft" },
        {
          title: "PR with mixed checks",
          state: "open",
          checks: [
            { context: "build-1", state: "success" },
            { context: "build-2", state: "success" },
            { context: "deploy", state: "failure" },
            { context: "security", state: "pending" },
          ],
        },
        { title: "PR with reviews", state: "open", commentCount: 3 },
      ],
    });

    for (const pr of repoFixture.prs) {
      const workspace = await openProjectViaDaemon(seedClient, pr.localPath);
      workspaceByTitle.set(pr.title, workspace.id);
    }
  });

  test.afterAll(async () => {
    await repoFixture?.cleanup().catch(() => undefined);
    await seedClient?.close().catch(() => undefined);
  });

  test.beforeEach(async () => {
    test.skip(!GITHUB_AUTH, "Requires GitHub authentication (gh auth login)");
    test.setTimeout(60_000);
  });

  test("renders an open PR with title, state, and repo line", async ({ page }) => {
    await gotoWorkspace(page, workspaceByTitle.get("Review selected start ref")!);
    await openPrPane(page);

    await expectPrPaneTitle(page, "Review selected start ref");
    await expectPrPaneState(page, "open");
  });

  test("renders merged state label and icon", async ({ page }) => {
    await gotoWorkspace(page, workspaceByTitle.get("Merged feature branch")!);
    await openPrPane(page);

    await expectPrPaneState(page, "merged");
    await expectPrPaneTitle(page, "Merged feature branch");
  });

  test("renders closed state label and icon", async ({ page }) => {
    await gotoWorkspace(page, workspaceByTitle.get("Closed without merge")!);
    await openPrPane(page);

    await expectPrPaneState(page, "closed");
    await expectPrPaneTitle(page, "Closed without merge");
  });

  test("renders draft state label and icon", async ({ page }) => {
    await gotoWorkspace(page, workspaceByTitle.get("Work in progress")!);
    await openPrPane(page);

    await expectPrPaneState(page, "draft");
    await expectPrPaneTitle(page, "Work in progress");
  });

  test("renders seeded checks in their success, failure, and pending groups", async ({ page }) => {
    await gotoWorkspace(page, workspaceByTitle.get("PR with mixed checks")!);
    await openPrPane(page);

    await expectPrPaneChecks(page, {
      success: ["build-1", "build-2"],
      failure: ["deploy"],
      pending: ["security"],
    });
  });

  test("renders every seeded activity comment", async ({ page }) => {
    await gotoWorkspace(page, workspaceByTitle.get("PR with reviews")!);
    await openPrPane(page);

    await expectPrPaneActivity(page, ["Test comment 1", "Test comment 2", "Test comment 3"]);
  });
});
