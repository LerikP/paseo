import { createWorkingCopyTestPlugin } from "../test-utils/working-copy-plugin.js";
import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { createGitFixture } from "../../test-utils/git-fixture.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestPaseoDaemon } from "../test-utils/paseo-daemon.js";
import { readPaseoWorktreeMetadata } from "../../utils/worktree-metadata.js";
import {
  createTestWorkspaceRegistry,
  openTestWorkspaceDatabase,
} from "../test-utils/workspace-registry.js";

const REPO_ROOT = path.resolve(fileURLToPath(new URL("../../../../..", import.meta.url)));
const WORKTRUNK_EXAMPLE = path.join(REPO_ROOT, "plugin-examples", "worktrunk");

test("opens a non-Git VCS checkout through the workspace API", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-vcs-plugin-"));
  const plugin = path.join(root, "plugin");
  const checkout = path.join(root, "checkout");
  const plain = path.join(root, "plain");
  await Promise.all([plugin, checkout, plain].map((dir) => mkdir(dir)));
  await writeFile(
    path.join(plugin, "paseo-plugin.json"),
    JSON.stringify({ id: "sample-vcs", requirements: { paseo: ">=0.20.3" } }),
  );
  await writeFile(
    path.join(plugin, "index.server.ts"),
    `
    import path from "node:path";
    import { existsSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
    import { defineRpc } from "@getpaseo/plugin";
    import { z } from "zod";
    export default function contribute(server) {
      let text = "sample change";
      let dirty = true;
      let ahead = 0;
      let staged = false;
      let branch = "feature";
      server.registerWorktreeManager({
        async create(request) {
          if (request.kind !== "branch-off" || request.baseRef !== "trunk" || request.branch !== "review") throw new Error("Wrong isolated workspace request");
          mkdirSync(request.path, { recursive: true });
          writeFileSync(path.join(request.path, ".sample-workspace"), "");
          return { type: "created", path: request.path };
        },
        async restore(request) {
          if (request.target.type !== "branch" || request.target.branch !== "review" || request.baseRef !== "trunk") throw new Error("Wrong restore target");
          mkdirSync(request.path);
          writeFileSync(path.join(request.path, ".sample-workspace"), "");
          return { type: "restored", path: request.path };
        },
        async remove(request) {
          if (!existsSync(path.join(request.path, ".sample-workspace"))) throw new Error("Unknown checkout");
          rmSync(request.path, { recursive: true });
          return { type: "removed" };
        },
      });
      const registration = server.registerVcsProvider({
        detect(cwd) {
          if (existsSync(path.join(cwd, ".sample-workspace"))) return { root: cwd };
          return path.basename(cwd) === "checkout" ? { root: cwd, forge: "sample-review" } : null;
        },
        status(cwd) {
          if (existsSync(path.join(cwd, ".sample-workspace"))) return { branch: "review", dirty: true, baseRef: "trunk", aheadBehind: { ahead: 0, behind: 0 } };
          return { branch, dirty, aheadBehind: { ahead, behind: 0 }, diffStat: { additions: 3, deletions: 1 } };
        },
        setStaged(root, paths, value) {
          if (path.basename(root) !== "checkout" || paths.join(",") !== "hello.txt") throw new Error("Wrong staging arguments");
          staged = value;
        },
        commit(root, { message, addAll }) {
          if (!staged) throw new Error("Nothing staged");
          if (path.basename(root) !== "checkout" || message !== "Record changes" || addAll) throw new Error("Wrong commit arguments");
          dirty = false;
          ahead++;
        },
        push() {
          ahead = 0;
        },
        switchBranch(root, name) {
          if (dirty || name !== "trunk") throw new Error("Cannot switch");
          branch = name;
          return { source: "local" };
        },
        renameBranch(root, name) {
          branch = name;
          return { currentBranch: branch };
        },
        commitFile(root, rev, filename) {
          if (rev !== "rev-42" || filename !== "old.txt") return null;
          return { path: filename, isNew: false, isDeleted: true, additions: 0, deletions: 1,
            hunks: [{ oldStart: 1, oldCount: 1, newStart: 0, newCount: 0, lines: [{ type: "remove", content: "previous" }] }] };
        },
        history() {
          return {
            baseRef: "trunk",
            commits: [{ sha: "rev-42", shortSha: "42", subject: text,
              authorName: "Sample", authorDate: "2026-01-08", isOnRemote: false, isOnBase: false, files: [] }],
          };
        },
        branches(root, options) {
          return ["feature", "trunk"]
            .filter(name => name.startsWith(options.query ?? ""))
            .map(name => ({ name, committerDate: 1, hasLocal: true, hasRemote: false }));
        },
        diff(root, compare) {
          if (compare.head.kind !== "worktree") return [];
          return [{
            path: "hello.txt", isNew: true, isDeleted: false, additions: 1, deletions: 0,
            hunks: [{ oldStart: 0, oldCount: 0, newStart: 1, newCount: 1,
              lines: [{ type: "add", content: text }] }],
          }];
        },
      });
      server.handle(defineRpc({
        name: "edit", input: z.object({ root: z.string() }), output: z.boolean(),
      }), ({ root }) => {
        text = "updated change";
        registration?.changed(root);
        return true;
      });
      return () => {};
    }
  `,
  );
  const daemon = await createTestPaseoDaemon({ pluginsEnabled: true });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await client.connect();
    expect((await client.installDirectoryPlugin(plugin)).status).toBe("running");
    const events = client.observeEvents(["checkout_status_update"]);
    let statusUpdates = 0;
    events.subscribe({
      snapshot() {},
      update(message) {
        if (
          message.type === "checkout_status_update" &&
          !message.payload.isGit &&
          message.payload.vcs?.providerId === "sample-vcs"
        ) {
          statusUpdates++;
        }
      },
    });
    await events.ready;
    const open = (directory: string) =>
      client.createWorkspace({
        source: { kind: "directory", path: directory },
      });
    expect(await open(plain)).toMatchObject({
      error: null,
      workspace: { workspaceKind: "directory" },
    });
    expect(await open(checkout)).toMatchObject({
      error: null,
      workspace: { workspaceKind: "local_checkout" },
    });
    const isolated = await client.createWorkspace({
      source: { kind: "worktree", cwd: checkout, branchName: "review", baseBranch: "trunk" },
    });
    expect(isolated.error).toBeNull();
    expect(isolated.workspace).toMatchObject({ workspaceKind: "worktree" });
    const isolatedPath = isolated.workspace!.workspaceDirectory;
    expect(await client.listCheckoutWorktrees(checkout)).toEqual([
      expect.objectContaining({ path: isolatedPath, branchName: "review", containsCwd: false }),
    ]);
    expect(await client.archiveWorkspace(isolated.workspace!.id)).toMatchObject({
      removedDirectory: false,
      directoryLeftBehind: { path: isolatedPath },
    });
    expect(
      await client.archiveWorkspace(isolated.workspace!.id, undefined, { force: true }),
    ).toMatchObject({
      removedDirectory: true,
    });
    await expect(stat(isolatedPath)).rejects.toMatchObject({ code: "ENOENT" });
    await client.restoreWorkspace(isolated.workspace!.id);
    expect((await stat(isolatedPath)).isDirectory()).toBe(true);
    expect(
      await client.checkoutSetStaged(checkout, { paths: ["hello.txt"], staged: true }),
    ).toMatchObject({ success: true });
    expect(
      await client.checkoutSetStaged(checkout, { paths: ["hello.txt"], staged: false }),
    ).toMatchObject({ success: true });
    expect(
      await client.checkoutCommit(checkout, { message: "Record changes", addAll: false }),
    ).toMatchObject({ success: false });
    expect(
      await client.checkoutSetStaged(checkout, { paths: ["hello.txt"], staged: true }),
    ).toMatchObject({ success: true });
    expect(await client.getCheckoutStatus(checkout)).toMatchObject({
      error: null,
      vcs: {
        providerId: "sample-vcs",
        forge: "sample-review",
        capabilities: [
          "status",
          "history",
          "branches",
          "diff",
          "commit",
          "push",
          "switchBranch",
          "renameBranch",
          "commitFile",
          "setStaged",
          "worktree",
        ],
        status: { branch: "feature", dirty: true, diffStat: { additions: 3, deletions: 1 } },
      },
    });
    expect(await client.listCheckoutCommits(checkout)).toMatchObject({
      baseRef: "trunk",
      commits: [{ sha: "rev-42", subject: "sample change", isOnBase: false }],
    });
    expect(await client.getBranchSuggestions({ cwd: checkout, query: "tr" })).toMatchObject({
      error: null,
      branches: ["trunk"],
    });
    expect(await client.getCommitFileDiff(checkout, "rev-42", "old.txt")).toMatchObject({
      file: { path: "old.txt", deletions: 1 },
    });
    expect(await client.getCheckoutDiff(checkout, { mode: "all", baseRef: "trunk" })).toMatchObject(
      {
        error: null,
        files: [{ path: "hello.txt" }],
      },
    );
    const diff = await client.readDiff({
      cwd: checkout,
      base: { kind: "rev", rev: "HEAD" },
      head: { kind: "worktree" },
    });
    expect(diff).toMatchObject({
      phase: "ready",
      files: [
        {
          path: "hello.txt",
          additions: 1,
          hunks: [{ lines: [{ type: "add", content: "sample change" }] }],
        },
      ],
    });
    const stream = client.observeDiff({
      cwd: checkout,
      base: { kind: "rev", rev: "HEAD" },
      head: { kind: "worktree" },
    });
    let content: string | undefined;
    stream.subscribe({
      snapshot(state) {
        if (state.phase === "ready") content = state.files[0]?.hunks[0]?.lines[0]?.content;
      },
      update() {},
    });
    try {
      await expect.poll(() => content, { timeout: 10_000 }).toBe("sample change");
      await expect.poll(() => statusUpdates, { timeout: 10_000 }).toBeGreaterThan(0);
      const beforeEdit = statusUpdates;
      await client.invokePluginRpc("sample-vcs", "edit", { root: checkout });
      await expect.poll(() => content, { timeout: 10_000 }).toBe("updated change");
      await expect.poll(() => statusUpdates, { timeout: 10_000 }).toBeGreaterThan(beforeEdit);
      expect(await client.listCheckoutCommits(checkout)).toMatchObject({
        commits: [{ subject: "updated change" }],
      });
    } finally {
      await stream.release();
      await events.release();
    }
    expect(
      await client.checkoutCommit(checkout, { message: "Record changes", addAll: false }),
    ).toMatchObject({ success: true });
    expect(await client.getCheckoutStatus(checkout)).toMatchObject({
      vcs: { status: { dirty: false, aheadBehind: { ahead: 1 } } },
    });
    expect(await client.checkoutPush(checkout)).toMatchObject({ success: true });
    expect(await client.getCheckoutStatus(checkout)).toMatchObject({
      vcs: { status: { aheadBehind: { ahead: 0 } } },
    });
    expect(await client.checkoutPull(checkout)).toMatchObject({
      success: false,
      error: { message: expect.stringContaining("does not support pull") },
    });
    expect(await client.checkoutSwitchBranch(checkout, "trunk")).toMatchObject({
      success: true,
      source: "local",
    });
    expect(await client.renameBranch({ cwd: checkout, branch: "renamed" })).toMatchObject({
      success: true,
      currentBranch: "renamed",
    });
    expect(await client.getCheckoutStatus(checkout)).toMatchObject({
      vcs: { status: { branch: "renamed" } },
    });
    git(root, ["init", "-q"]);
    const literalPath = "stage[1].txt";
    await writeFile(path.join(root, literalPath), "stage me\n");
    await writeFile(path.join(root, "stage1.txt"), "leave unstaged\n");
    expect(
      await client.checkoutSetStaged(root, { paths: [literalPath], staged: true }),
    ).toMatchObject({ success: true });
    expect(git(root, ["diff", "--cached", "--name-only"]).trim()).toBe(literalPath);
    expect(
      await client.checkoutSetStaged(root, { paths: [literalPath], staged: false }),
    ).toMatchObject({ success: true });
    expect(git(root, ["diff", "--cached", "--name-only"]).trim()).toBe("");
    expect(await readFile(path.join(root, literalPath), "utf8")).toBe("stage me\n");
    expect(
      await client.checkoutSetStaged(checkout, { paths: ["../stage1.txt"], staged: true }),
    ).toMatchObject({
      success: false,
      error: { message: expect.stringContaining("checkout-relative") },
    });
    const sentinel = path.join(checkout, "tracked.txt");
    await writeFile(sentinel, "original\n");
    git(root, ["add", "checkout/tracked.txt"]);
    git(root, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "commit",
      "-qm",
      "base",
    ]);
    const gitWorkspace = await client.createWorkspace({
      source: {
        kind: "worktree",
        cwd: root,
        branchName: "native-review",
        baseBranch: git(root, ["branch", "--show-current"]).trim(),
      },
    });
    expect(gitWorkspace.error).toBeNull();
    expect(
      git(gitWorkspace.workspace!.workspaceDirectory, ["branch", "--show-current"]).trim(),
    ).toBe("native-review");
    expect(await client.archiveWorkspace(gitWorkspace.workspace!.id)).toMatchObject({
      removedDirectory: true,
    });
    await writeFile(sentinel, "preserve this edit\n");
    expect(await client.checkoutDiscardChanges(checkout, { paths: ["tracked.txt"] })).toMatchObject(
      {
        success: false,
        error: { message: expect.stringContaining("does not support discard") },
      },
    );
    expect(await readFile(sentinel, "utf8")).toBe("preserve this edit\n");
    const unsupportedStash = {
      error: { message: expect.stringContaining("does not support stash") },
    };
    expect(await client.stashList(checkout)).toMatchObject(unsupportedStash);
    expect(await client.stashSave(checkout)).toMatchObject({ success: false, ...unsupportedStash });
    expect(await client.stashPop(checkout, 0)).toMatchObject({
      success: false,
      ...unsupportedStash,
    });
    expect(
      await client.checkoutMergeFromBase(checkout, { baseRef: "HEAD", requireCleanTarget: false }),
    ).toMatchObject({
      success: false,
      error: { message: expect.stringContaining("does not support merge") },
    });
    expect(await readFile(sentinel, "utf8")).toBe("preserve this edit\n");
    await client.disablePlugin("sample-vcs");
    const alias = path.join(root, "checkout-alias");
    await symlink(checkout, alias, "junction");
    expect(await client.checkoutPull(alias)).toMatchObject({
      success: false,
      error: { message: expect.stringContaining("sample-vcs") },
    });
    expect(
      await client.checkoutCommit(checkout, { message: "do not commit to parent" }),
    ).toMatchObject({
      success: false,
      error: { message: expect.stringContaining("sample-vcs") },
    });
    expect(git(root, ["rev-list", "--count", "HEAD"]).trim()).toBe("1");
    await client.enablePlugin("sample-vcs");
    expect(await client.getCheckoutStatus(checkout)).toMatchObject({
      vcs: { providerId: "sample-vcs" },
    });
  } finally {
    await client.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);

test("manages a provider working copy from the selected project", async () => {
  const fixture = await createWorkingCopyTestPlugin();
  const { plugin, source, project } = fixture;
  const daemon = await createTestPaseoDaemon({ pluginsEnabled: true });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await client.connect();
    expect((await client.installDirectoryPlugin(plugin)).status).toBe("running");
    const result = await client.createWorkspace({
      source: { kind: "worktree", cwd: project, branchName: "review", baseBranch: "main" },
    });
    expect(result.error).toBeNull();
    const workspace = result.workspace!;
    const cwd = workspace.workspaceDirectory;
    const root = path.dirname(cwd);
    expect(path.basename(cwd)).toBe("project");
    expect(root).not.toBe(source);
    expect(workspace.vcs?.capabilities).toEqual(
      expect.arrayContaining(["worktree", "deleteWorkingCopy", "reconnectWorkingCopy"]),
    );
    const edit = path.join(cwd, "edit");
    await writeFile(edit, "local edit");
    const remove = () =>
      client.archiveWorkspace(workspace.id, undefined, { deleteWorkingCopy: true, force: true });
    expect(await remove()).toMatchObject({
      error: expect.stringContaining("Protected local edit"),
      archivedAt: null,
    });
    await writeFile(path.join(root, "offline"), "");
    await client.restoreWorkspace(workspace.id);
    expect(await readFile(edit, "utf8")).toBe("local edit");
    expect(await client.getCheckoutStatus(cwd)).toMatchObject({
      vcs: { status: { branch: "review", dirty: true } },
    });
    await rm(edit);
    expect(await remove()).toMatchObject({ error: null, removedDirectory: true });
    await expect(client.restoreWorkspace(workspace.id)).rejects.toThrow("deleted");
    await expect(stat(root)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await client.close();
    await daemon.close();
    await fixture.cleanup();
  }
}, 60_000);

test("opens the provider project root and retains the backing copy across restarts", async () => {
  const { temp, source, plugin, options } = await nestedWorkingCopyFixture(true);
  let daemon = await createTestPaseoDaemon(options);
  let client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await client.connect();
    expect((await client.installDirectoryPlugin(plugin)).status).toBe("running");
    expect(
      (
        await client.addProject(source, undefined, {
          providerId: "nested-copy",
          projectRoot: source,
        })
      ).error,
    ).toBeNull();
    for (const branch of ["returned", "lost"]) {
      const created = await client.createWorkspace({
        source: {
          kind: "worktree",
          cwd: path.join(source, "selected"),
          branchName: branch,
          baseBranch: "main",
        },
      });
      expect(created.error).toBeNull();
      const copy = await readFile(path.join(source, branch), "utf8");
      expect(copy).toBe(path.join(temp, "copies", branch));
      const project = path.join(copy, "apps", "editor");
      expect(created.workspace).toMatchObject({
        workspaceDirectory: project,
        vcs: { root: project },
      });
      const id = created.workspace!.id;
      await writeFile(path.join(project, "edit"), branch);
      await writeFile(path.join(copy, "offline"), "");
      await client.close();
      await daemon.close();
      daemon = await createTestPaseoDaemon({
        ...options,
        plugins: { "nested-copy": { source: "directory", path: plugin, enabled: true } },
      });
      client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
      await client.connect();
      await writeFile(path.join(copy, "changed"), "");
      await expect(client.restoreWorkspace(id)).rejects.toThrow("different project root");
      expect(
        await client.archiveWorkspace(id, undefined, { deleteWorkingCopy: true }),
      ).toMatchObject({
        error: expect.stringContaining("different project root"),
        archivedAt: null,
      });
      expect((await stat(path.join(copy, "offline"))).isFile()).toBe(true);
      await rm(path.join(copy, "changed"));
      await client.restoreWorkspace(id);
      expect(await readFile(path.join(project, "edit"), "utf8")).toBe(branch);
      expect(
        await client.archiveWorkspace(id, undefined, { deleteWorkingCopy: true }),
      ).toMatchObject({
        error: null,
        removedDirectory: true,
      });
      await expect(stat(copy)).rejects.toMatchObject({ code: "ENOENT" });
    }
  } finally {
    await client.close();
    await daemon.close();
    await rm(temp, { recursive: true, force: true });
  }
}, 90_000);

test("rejects invalid provider project roots and rolls back a failed workspace registration", async () => {
  const { temp, source, plugin, options } = await nestedWorkingCopyFixture();
  const daemon = await createTestPaseoDaemon(options);
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await client.connect();
    expect((await client.installDirectoryPlugin(plugin)).status).toBe("running");
    const foreign = path.join(temp, "foreign-plugin");
    await mkdir(foreign);
    await writeFile(
      path.join(foreign, "paseo-plugin.json"),
      JSON.stringify({
        id: "another-owner",
        requirements: { paseo: ">=0.21.0" },
      }),
    );
    await writeFile(
      path.join(foreign, "index.server.ts"),
      `
      import path from "node:path";
      import { existsSync } from "node:fs";
      export default function contribute(server) {
        server.registerVcsProvider({ detect(cwd) {
          return existsSync(path.join(cwd, "foreign-owner")) ? { root: cwd } : null;
        } });
        return () => {};
      }
    `,
    );
    expect((await client.installDirectoryPlugin(foreign)).status).toBe("running");
    const create = (branchName: string) =>
      client.createWorkspace({
        source: {
          kind: "worktree",
          cwd: source,
          branchName,
          baseBranch: "main",
        },
      });
    const target = path.join(temp, "copies", "same-name");
    const attempts = await Promise.all([create("same-name"), create("same_name")]);
    expect(attempts.filter((attempt) => !attempt.error)).toHaveLength(1);
    expect(attempts.find((attempt) => attempt.error)?.error).toContain(
      `Worktree already exists: ${target}`,
    );
    expect((await create("same-name")).error).toContain(`Worktree already exists: ${target}`);
    for (const [branch, reason] of [
      ["outside", "Invalid project root"],
      ["relative", "Invalid project root"],
      ["wrong-root", "cannot open"],
      ["wrong-owner", "cannot open"],
      ["link", "path has changed"],
      ["conflicting", "conflicting project roots"],
    ] as const) {
      expect(await create(branch)).toMatchObject({
        workspace: null,
        error: expect.stringContaining(reason),
      });
    }
    // Fail config seeding after the checkout and its owner have been verified.
    await mkdir(path.join(source, "paseo.json"));
    const failed = await create("rollback");
    expect(failed.workspace).toBeNull();
    expect(failed.error).toContain(path.join(source, "paseo.json"));
    const copy = await readFile(path.join(source, "rollback"), "utf8");
    await expect(stat(copy)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await stat(source)).isDirectory()).toBe(true);
  } finally {
    await client.close();
    await daemon.close();
    await rm(temp, { recursive: true, force: true });
  }
}, 60_000);

test("uses a plugin forge from a separate non-Git VCS checkout", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-plugin-forge-"));
  const checkout = path.join(root, "checkout");
  const readOnlyCheckout = path.join(root, "read-only");
  const mergeCheckout = path.join(root, "merge-only");
  await Promise.all([mkdir(checkout), mkdir(readOnlyCheckout), mkdir(mergeCheckout)]);
  async function plugin(id: string, contribution: string) {
    const directory = path.join(root, id);
    await mkdir(directory);
    await writeFile(
      path.join(directory, "paseo-plugin.json"),
      JSON.stringify({
        id,
        requirements: { paseo: ">=0.20.3" },
      }),
    );
    await writeFile(
      path.join(directory, "index.server.ts"),
      `import path from "node:path";
       import {readFileSync, appendFileSync} from "node:fs";
       export default function contribute(server) { ${contribution}; return () => {}; }`,
    );
    return directory;
  }
  const vcs = await plugin(
    "test-working-copy",
    `
    server.registerVcsProvider({
      detect(cwd) {
        if (path.basename(cwd) === "merge-only") return { root: cwd, forge: "test-merge" };
        if (path.basename(cwd) === "read-only") return { root: cwd, forge: "test-read-only" };
        return path.basename(cwd) === "checkout" ? { root: cwd, forge: "test-review" } : null;
      },
      branches() { return [{ name: "feature", committerDate: 1, hasLocal: true, hasRemote: false }]; },
      status() { return { branch: "feature", baseRef: "trunk", dirty: false }; },
    });
  `,
  );
  const url = "http://127.0.0.1:8080/changes/42";
  const review = await plugin(
    "test-review",
    `
    let title = "Checkout review";
    let draft = false;
    let autoMerge = false;
    let resolved = false;
    const replies = [];
    const comments = [];
    function record(cwd, operation) { appendFileSync(path.join(cwd, "writes"), operation + "\\n"); }
    function facts(cwd) { return JSON.parse(readFileSync(path.join(cwd, "facts"), "utf8")); }
    server.registerForge({
      supportsDraftCreation: true,
      getCheckDetails({checkRunId, prNumber}) {
        if (prNumber !== 42) throw new Error("Wrong PR");
        return {checkRunId, name:"build", output:{summary:"job output"}};
      },
      publish({cwd}) {
        record(cwd, "publish");
        if (facts(cwd).refuse) throw new Error("Publication refused");
        draft = false;
      },
      enableAutoMerge({method}) {
        if (method !== undefined) throw new Error("Method is service-controlled");
        autoMerge = true;
      },
      disableAutoMerge({cwd}) {
        record(cwd, "disable");
        if (facts(cwd).refuse) throw new Error("Cancellation refused");
        autoMerge = false;
      },
      listThreads({cursor}) {
        const comment = { id:"first", author:"Reviewer", createdAt:1, body:"Please clarify" };
        if (cursor === "page2") return {threads: comments, nextCursor:null};
        return {threads:[{threadId:"thread", iterationId:"0", resolved, comment, replies,
          anchor:{path:"src/lib.ts", side:"base", startLine:5, endLine:8}}], nextCursor:"page2"};
      },
      comment({body}) {
        comments.push({threadId:"general", resolved:false, comment:{id:"posted", author:"User", createdAt:2, body}, replies:[]});
      },
      reply({cwd, threadId, iterationId, body}) {
        record(cwd, "reply");
        if (facts(cwd).refuse) throw new Error("Reply refused");
        if (threadId !== "thread" || iterationId !== "0") throw new Error("Wrong thread iteration");
        replies.push({id:"reply", author:"User", createdAt:3, body});
      },
      resolve({threadId, iterationId}) {
        if (threadId !== "thread" || iterationId !== "0") throw new Error("Wrong thread iteration");
        resolved = true;
      },
      getCurrentPullRequest({ cwd, head }) {
        if (path.basename(cwd) !== "checkout" || head !== "feature") throw new Error("Wrong checkout");
        const { iteration, merged } = facts(cwd);
        return { number: 42, title, isDraft:draft, autoMergeEnabled:autoMerge, iterationId: String(iteration),
          checks: iteration === 4 ? [] : iteration === 3 ? null : [{ name: "build", status: ["pending", "failure", "success"][iteration], checkRunId: 7, url: null }],
          reviewDecision: iteration === 2 ? "approved" : "pending",
          mergeable: iteration === 2 ? "MERGEABLE" : "UNKNOWN", url: ${JSON.stringify(url)}, state: merged ? "merged" : "open", baseRefName: "trunk", headRefName: head };
      },
      createPullRequest(input) {
        if (input.base !== "trunk" || input.head !== "feature") throw new Error("Wrong refs");
        title = input.title;
        draft = input.draft === true;
        return { number: 42, url: ${JSON.stringify(url)} };
      },
    });
  `,
  );
  const mergeOnly = await plugin(
    "test-merge",
    `
    let merged = false;
    server.registerForge({
      getCurrentPullRequest(){return {number:42,title:"Merge test",url:${JSON.stringify(url)},state:merged ? "merged":"open",baseRefName:"trunk",headRefName:"feature"};},
      mergeMethods:["rebase"],
      merge({method}){if(method !== "rebase") throw new Error("Wrong method"); merged=true;}
    });`,
  );
  const readOnly = await plugin(
    "test-read-only",
    `
    server.registerForge({ getCurrentPullRequest() { return {number:42, title:"Read only", url:${JSON.stringify(url)}, state:"open", baseRefName:"trunk", headRefName:"feature"}; },
      listThreads(){return {threads:[],nextCursor:null};} });
  `,
  );
  const daemon = await createTestPaseoDaemon({ pluginsEnabled: true });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await client.connect();
    expect((await client.installDirectoryPlugin(vcs)).status).toBe("running");
    expect(
      await client.createWorkspace({ source: { kind: "directory", path: checkout } }),
    ).toMatchObject({ error: null });
    expect(await client.checkoutPrStatus(checkout)).toMatchObject({ status: null });
    const setFacts = (iteration: number, refuse = false, merged = false) =>
      writeFile(path.join(checkout, "facts"), JSON.stringify({ iteration, refuse, merged }));
    await setFacts(0);
    expect((await client.installDirectoryPlugin(review)).status).toBe("running");
    const current = () => client.checkoutPrStatus(checkout);
    const actions = [
      "create",
      "createDraft",
      "getCheckDetails",
      "publish",
      "enableAutoMerge",
      "disableAutoMerge",
      "listThreads",
      "comment",
      "reply",
      "resolve",
    ];
    const expected = { number: 42, url, title: "Checkout review", state: "open" };
    await expect
      .poll(current, { timeout: 10_000 })
      .toMatchObject({ status: expected, forge: "test-review", forgeActions: actions });
    expect(
      await client.checkoutForgeGetCheckDetails({
        cwd: checkout,
        changeRequestNumber: 42,
        checkRunId: 7,
      }),
    ).toMatchObject({ error: null, details: { output: { summary: "job output" } } });
    for (const [iteration, status] of [
      "pending",
      "failure",
      "success",
      "unavailable",
      "none",
    ].entries()) {
      await setFacts(iteration);
      await client.checkoutRefresh(checkout);
      await expect.poll(current, { timeout: 10_000 }).toMatchObject({
        status: {
          checksStatus: iteration === 3 ? "none" : status,
          reviewDecision: iteration === 2 ? "approved" : "pending",
          mergeable: iteration === 2 ? "MERGEABLE" : "UNKNOWN",
          checks: iteration >= 3 ? [] : [{ name: "build", status, checkRunId: 7 }],
          pluginReview: { iterationId: String(iteration), checksAvailable: iteration !== 3 },
        },
      });
    }
    expect(await client.checkoutPrCreate(checkout, { draft: true })).toMatchObject({
      number: 42,
      url,
      error: null,
    });
    await expect
      .poll(current, { timeout: 10_000 })
      .toMatchObject({ status: { title: "feature", isDraft: true } });
    const target = { cwd: checkout, forge: "test-review", prNumber: 42 };
    const act = (action: Parameters<typeof client.applyForgeReviewAction>[0]["action"]) =>
      client.applyForgeReviewAction({ ...target, action });
    await setFacts(4, true);
    expect((await act({ kind: "publish", iterationId: "4" })).error?.message).toContain(
      "Publication refused",
    );
    expect(
      (await act({ kind: "reply", threadId: "thread", iterationId: "0", body: "Retry later" }))
        .error?.message,
    ).toContain("Reply refused");
    expect((await current()).status?.isDraft).toBe(true);
    await setFacts(4);
    expect((await act({ kind: "publish", iterationId: "4" })).error).toBeNull();
    await expect
      .poll(current, { timeout: 10_000 })
      .toMatchObject({ status: { number: 42, isDraft: false } });
    expect((await act({ kind: "merge", iterationId: "4" })).error?.message).toContain(
      "does not support",
    );
    expect(
      (await act({ kind: "enableAutoMerge", method: "merge", iterationId: "4" })).error?.message,
    ).toContain("Unsupported merge method");
    expect((await act({ kind: "enableAutoMerge", iterationId: "4" })).error).toBeNull();
    await expect
      .poll(current, { timeout: 10_000 })
      .toMatchObject({ status: { state: "open", pluginReview: { autoMergeEnabled: true } } });
    await setFacts(4, true);
    expect((await act({ kind: "disableAutoMerge" })).error?.message).toContain(
      "Cancellation refused",
    );
    await setFacts(4);
    expect((await act({ kind: "disableAutoMerge" })).error).toBeNull();
    await expect
      .poll(current, { timeout: 10_000 })
      .toMatchObject({ status: { pluginReview: { autoMergeEnabled: false } } });
    expect((await act({ kind: "comment", body: "General comment" })).error).toBeNull();
    expect(
      (
        await act({
          kind: "reply",
          threadId: "thread",
          iterationId: "0",
          body: "Earlier iteration",
        })
      ).error,
    ).toBeNull();
    expect((await act({ kind: "resolve", threadId: "thread", iterationId: "0" })).error).toBeNull();
    const first = await client.listForgeThreads(target);
    expect(first.page).toMatchObject({
      nextCursor: "page2",
      threads: [
        {
          iterationId: "0",
          resolved: true,
          anchor: { path: "src/lib.ts", side: "base", startLine: 5, endLine: 8 },
          replies: [{ author: "User", body: "Earlier iteration" }],
        },
      ],
    });
    expect(
      (await client.listForgeThreads({ ...target, cursor: first.page!.nextCursor! })).page,
    ).toMatchObject({ nextCursor: null, threads: [{ comment: { body: "General comment" } }] });
    expect((await current()).status?.reviewDecision).toBe("pending");
    expect((await act({ kind: "enableAutoMerge", iterationId: "4" })).error).toBeNull();
    await setFacts(4, false, true);
    await client.checkoutRefresh(checkout);
    await expect.poll(current, { timeout: 10_000 }).toMatchObject({ status: { isMerged: true } });
    await setFacts(0);
    await client.disablePlugin("test-review");
    await expect
      .poll(current, { timeout: 10_000 })
      .toMatchObject({ status: null, githubFeaturesEnabled: false });
    expect(await client.checkoutPrCreate(checkout, {})).toMatchObject({
      error: { message: expect.any(String) },
    });
    expect(await client.getCheckoutStatus(checkout)).toMatchObject({
      vcs: { status: { branch: "feature" } },
    });
    expect(await client.getBranchSuggestions({ cwd: checkout })).toMatchObject({
      error: null,
      branches: ["feature"],
    });
    expect((await client.listForgeThreads(target)).error).not.toBeNull();
    await client.enablePlugin("test-review");
    await expect
      .poll(current, { timeout: 10_000 })
      .toMatchObject({ status: expected, forgeActions: actions });
    expect((await client.listForgeThreads(target)).page?.threads[0]?.replies).toEqual([]);
    expect((await readFile(path.join(checkout, "writes"), "utf8")).trim().split("\n")).toEqual([
      "publish",
      "reply",
      "publish",
      "disable",
      "disable",
      "reply",
    ]);
    expect((await client.installDirectoryPlugin(readOnly)).status).toBe("running");
    expect(await client.checkoutPrStatus(readOnlyCheckout)).toMatchObject({
      forge: "test-read-only",
      githubFeaturesEnabled: true,
      status: { title: "Read only" },
      forgeActions: ["listThreads"],
    });
    const readTarget = { ...target, cwd: readOnlyCheckout, forge: "test-read-only" };
    expect((await client.listForgeThreads(readTarget)).page).toEqual({
      threads: [],
      nextCursor: null,
    });
    expect(
      (
        await client.applyForgeReviewAction({
          ...readTarget,
          action: { kind: "comment", body: "forbidden" },
        })
      ).error?.message,
    ).toContain("does not support");
    expect((await client.installDirectoryPlugin(mergeOnly)).status).toBe("running");
    const mergeTarget = { ...target, cwd: mergeCheckout, forge: "test-merge" };
    expect(await client.checkoutPrStatus(mergeCheckout)).toMatchObject({
      forgeActions: ["merge"],
      status: { pluginReview: { mergeMethods: ["rebase"] } },
    });
    expect(
      (
        await client.applyForgeReviewAction({
          ...mergeTarget,
          action: { kind: "merge", method: "squash" },
        })
      ).error?.message,
    ).toContain("Unsupported merge method");
    expect(
      (
        await client.applyForgeReviewAction({
          ...mergeTarget,
          action: { kind: "merge", method: "rebase" },
        })
      ).error,
    ).toBeNull();
    await expect
      .poll(() => client.checkoutPrStatus(mergeCheckout), { timeout: 10_000 })
      .toMatchObject({ status: { isMerged: true } });
    expect(await client.checkoutPrCreate(readOnlyCheckout, {})).toMatchObject({
      number: null,
      error: { message: expect.stringContaining("does not support") },
    });
  } finally {
    await client.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);

async function nestedWorkingCopyFixture(explicitOnly = false) {
  const temp = await realpath(await mkdtemp(path.join(tmpdir(), "paseo-provider-project-")));
  const source = path.join(temp, "source");
  const plugin = path.join(temp, "plugin");
  const home = path.join(temp, "state");
  await Promise.all([mkdir(path.join(source, "selected"), { recursive: true }), mkdir(plugin)]);
  await writeFile(
    path.join(plugin, "paseo-plugin.json"),
    JSON.stringify({
      id: "nested-copy",
      requirements: { paseo: ">=0.21.0" },
    }),
  );
  await writeFile(
    path.join(plugin, "index.server.ts"),
    `
    import path from "node:path";
    import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync, symlinkSync } from "node:fs";
    export default function contribute(server) {
      const source = ${JSON.stringify(source)};
      const project = copy => path.join(copy, "apps", "editor");
      const marker = copy => path.join(copy, "branch");
      server.registerVcsProvider({
        workingCopyRoot: ${JSON.stringify(path.join(temp, "copies"))},
        detect(cwd) {
          return ${explicitOnly} ? null : this.openProject(cwd, cwd === path.join(source,"selected") ? source : cwd);
        },
        openProject(cwd, projectRoot) {
          if ((cwd === source || cwd === path.join(source, "selected")) && projectRoot === source) return { root: source };
          const copy = path.dirname(path.dirname(cwd));
          if (projectRoot === cwd && cwd === project(copy) && existsSync(marker(copy)) && !existsSync(path.join(copy, "offline")))
            return { root: cwd };
          return null;
        },
        workingCopyState(root, copy) {
          if (root !== source) throw new Error("Wrong source");
          if (!existsSync(marker(copy))) return "missing";
          const state = existsSync(path.join(copy, "offline")) ? "disconnected" : "connected";
          if (existsSync(path.join(copy, "changed")) || readFileSync(marker(copy), "utf8") === "conflicting")
            return { state, projectRoot: path.join(copy, "other") };
          return readFileSync(marker(copy), "utf8") === "lost" || path.basename(copy) === "same-name"
            ? { state, projectRoot: project(copy) } : state;
        },
        async createWorkingCopy(root, {path: copy, branch, sourceProjectDirectory}) {
          if (path.basename(copy) === "same-name") await new Promise(resolve => setTimeout(resolve, 200));
          if (["returned", "lost"].includes(branch) && sourceProjectDirectory !== path.join(source, "selected"))
            throw new Error("Wrong selected project");
          mkdirSync(copy);
          mkdirSync(project(copy), {recursive: true});
          writeFileSync(marker(copy), branch);
          writeFileSync(path.join(source, branch), copy);
          if (branch === "lost") throw new Error("Create reply lost");
          if (branch === "wrong-owner") writeFileSync(path.join(project(copy), "foreign-owner"), "");
          if (branch === "outside") return {projectRoot: source};
          if (branch === "relative") return {projectRoot: "apps/editor"};
          if (branch === "wrong-root") return {projectRoot: path.dirname(project(copy))};
          if (branch === "link") {
            const link = path.join(copy, "link");
            symlinkSync(source, link, "junction");
            return {projectRoot: link};
          }
          return {projectRoot: project(copy)};
        },
        reconnectWorkingCopy(root, copy) {
          unlinkSync(path.join(copy, "offline"));
          throw new Error("Reconnect reply lost");
        },
        deleteWorkingCopy(root, copy) {
          if (!existsSync(marker(copy))) throw new Error("Wrong copy");
          rmSync(copy, { recursive: true });
          throw new Error("Delete reply lost");
        },
      });
      return () => {};
    }
  `,
  );
  const options = {
    pluginsEnabled: true,
    paseoHomeRoot: home,
    staticDir: path.join(temp, "static"),
    cleanup: false,
  };
  return { temp, source, plugin, options };
}

function git(cwd: string, args: string[]): string {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8", stdio: "pipe" },
  ).trim();
}

async function createRepo(dir: string): Promise<string> {
  await createGitFixture({ dir });
  return realpath(dir);
}

async function createFakeWorktrunkCli(dir: string, logFile: string): Promise<string> {
  const scriptPath = path.join(dir, "fake-wt.mjs");
  await writeFile(
    scriptPath,
    `#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const rawArgs = process.argv.slice(2);
let cwd = process.cwd();
const args = [];
for (let index = 0; index < rawArgs.length; index++) {
  if (rawArgs[index] === "-C" && rawArgs[index + 1]) {
    cwd = path.resolve(rawArgs[++index]);
  } else {
    args.push(rawArgs[index]);
  }
}

const command = args[0];
if (command === "switch") {
  const create = args.includes("--create");
  const baseIdx = args.indexOf("--base");
  const base = baseIdx !== -1 ? args[baseIdx + 1] : undefined;
  const pathIdx = args.indexOf("--path");
  const explicitPath = pathIdx !== -1 ? args[pathIdx + 1] : undefined;
  const skip = new Set(["switch", "--create", "--no-cd", "--yes", "--no-hooks", "--format=json"]);
  if (baseIdx !== -1) {
    skip.add("--base");
    skip.add(base);
  }
  if (pathIdx !== -1) {
    skip.add("--path");
    skip.add(explicitPath);
  }
  const branch = args.find((arg) => !skip.has(arg));
  if (!branch) {
    console.error("missing branch");
    process.exit(1);
  }
  if (!create && !explicitPath && branch === "main") {
    appendFileSync(
      ${JSON.stringify(logFile)},
      JSON.stringify({ command: "switch", cwd, branch, action: "existing", args }) + "\\n",
    );
    process.stdout.write(JSON.stringify({ path: cwd, branch, action: "existing" }) + "\\n");
    process.exit(0);
  }
  const repoName = path.basename(cwd);
  const target =
    explicitPath ?? path.join(path.dirname(cwd), \`\${repoName}.\${branch.replaceAll("/", "-")}\`);
  mkdirSync(path.dirname(target), { recursive: true });
  const gitArgs = create
    ? ["worktree", "add", "-b", branch, target, ...(base ? [base] : [])]
    : ["worktree", "add", target, branch];
  execFileSync("git", gitArgs, { cwd, stdio: "pipe" });
  writeFileSync(path.join(target, ".wt-hook-ran"), create ? "pre-start" : "reopen");
  appendFileSync(
    ${JSON.stringify(logFile)},
    JSON.stringify({ command: "switch", cwd, branch, base, create, explicitPath, target, args }) + "\\n",
  );
  process.stdout.write(JSON.stringify({ path: target, branch, action: "created", created_branch: create }) + "\\n");
  if (branch.endsWith("fail-pre-start") && !existsSync(path.join(cwd, ".setup-fixed"))) {
    console.error("pre-start hook failed");
    process.exit(1);
  }
  process.exit(0);
}

if (command === "remove") {
  const target = path.resolve(args.at(-1));
  const keptRefs = execFileSync("git", ["for-each-ref", "--format=%(refname)", "refs/paseo/kept-commits"], {
    cwd,
    encoding: "utf8",
    stdio: "pipe",
  })
    .trim()
    .split("\\n")
    .filter(Boolean);
  appendFileSync(
    ${JSON.stringify(logFile)},
    JSON.stringify({ command: "remove", cwd, target, args, keptRefsCount: keptRefs.length }) + "\\n",
  );
  execFileSync("git", ["worktree", "remove", target, "--force"], { cwd, stdio: "pipe" });
  process.exit(0);
}

if (command === "config" && args[1] === "state" && args[2] === "marker") {
  appendFileSync(
    ${JSON.stringify(logFile)},
    JSON.stringify({ command: "marker", cwd, args: args.slice(3) }) + "\\n",
  );
  process.exit(0);
}

console.error("unexpected wt command: " + rawArgs.join(" "));
process.exit(1);
`,
  );
  if (process.platform === "win32") {
    const cmdPath = path.join(dir, "fake-wt.cmd");
    await writeFile(cmdPath, `@node "${scriptPath}" %*\r\n`);
    return cmdPath;
  }
  await chmod(scriptPath, 0o755);
  return scriptPath;
}

test("plugin-examples/worktrunk manages create, before-hook chaining, archive with kept-commits, and restore across daemon restarts", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-worktrunk-example-"));
  const repository = await createRepo(path.join(root, "repo"));
  git(repository, ["branch", "release"]);
  const wtLog = path.join(root, "wt-log.jsonl");
  const fakeWt = await createFakeWorktrunkCli(root, wtLog);
  const previousBin = process.env.WORKTRUNK_BIN;
  process.env.WORKTRUNK_BIN = fakeWt;

  const transformPluginDir = path.join(root, "a-branch-transform");
  await mkdir(transformPluginDir);
  await writeFile(
    path.join(transformPluginDir, "paseo-plugin.json"),
    JSON.stringify({ id: "a-branch-transform", requirements: { paseo: ">=0.14.0" } }),
  );
  await writeFile(
    path.join(transformPluginDir, "index.server.ts"),
    `import { existsSync } from "node:fs";
import path from "node:path";
export default function contribute(server) {
  const removeBefore = server.addHook("worktree.create.before", async ({ request }) => {
    if (request.kind !== "branch-off") return;
    return { ...request, branch: "team/" + request.branch, baseRef: "release" };
  });
  const removeAfter = server.addHook("worktree.create.after", async ({ worktree }) => {
    if (worktree.branch === "team/fail-after" && !existsSync(path.join(worktree.sourceCheckout, ".after-fixed"))) {
      throw new Error("Paseo after-hook failed");
    }
  });
  return () => {
    removeBefore();
    removeAfter();
  };
}
`,
  );

  let daemon = await createTestPaseoDaemon({
    paseoHomeRoot: path.join(root, "state"),
    cleanup: false,
  });
  let client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await client.connect();
    await client.patchDaemonConfig({ pluginsEnabled: true });
    expect((await client.installDirectoryPlugin(transformPluginDir)).status).toBe("running");
    expect((await client.installDirectoryPlugin(WORKTRUNK_EXAMPLE)).status).toBe("running");

    const created = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, worktreeSlug: "feat-one" },
    });
    expect(created.error).toBeNull();
    const workspaceId = created.workspace!.id;
    const worktreePath = created.workspace!.workspaceDirectory;
    const expectedPath = path.join(path.dirname(repository), "repo.team-feat-one");
    expect(await realpath(worktreePath)).toBe(await realpath(expectedPath));
    expect(git(worktreePath, ["branch", "--show-current"])).toBe("team/feat-one");
    expect(await readFile(path.join(worktreePath, ".wt-hook-ran"), "utf8")).toBe("pre-start");

    const metadata = await readPaseoWorktreeMetadata(worktreePath);
    expect(metadata).toMatchObject({
      baseRefName: "release",
      baseRef: "refs/heads/release",
      worktreeManagerPluginId: "worktrunk",
      changeRequestLookupTarget: {
        headRef: "team/feat-one",
        localBranchName: "team/feat-one",
      },
    });
    // Worktree manager plugins own branch/directory naming, so auto-rename must stay skipped.
    expect(
      metadata && "firstAgentBranchAutoName" in metadata
        ? metadata.firstAgentBranchAutoName
        : undefined,
    ).toBeUndefined();

    // Checking out a branch already checked out in the main repo causes wt to return
    // action="existing", so the example declines and Paseo falls back to Git.
    const checkedOutMain = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, action: "checkout", refName: "main" },
    });
    expect(checkedOutMain.error).toBeNull();
    expect(
      (await readPaseoWorktreeMetadata(checkedOutMain.workspace!.workspaceDirectory))
        ?.worktreeManagerPluginId,
    ).toBeUndefined();
    await client.archiveWorkspace(checkedOutMain.workspace!.id);

    // If wt exits non-zero after creating the worktree (e.g. pre-start hook failure),
    // the example cleans up the partial worktree from stdout before rethrowing.
    const failedPreStart = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, worktreeSlug: "fail-pre-start" },
    });
    expect(failedPreStart.workspace).toBeNull();
    expect(failedPreStart.error).toContain("pre-start hook failed");
    await expect(
      stat(path.join(path.dirname(repository), "repo.team-fail-pre-start")),
    ).rejects.toMatchObject({ code: "ENOENT" });

    await writeFile(path.join(repository, ".setup-fixed"), "");
    const retried = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, worktreeSlug: "fail-pre-start" },
    });
    expect(retried.error).toBeNull();
    const retriedPath = retried.workspace!.workspaceDirectory;
    expect(git(retriedPath, ["branch", "--show-current"])).toBe("team/fail-pre-start");
    expect(await readFile(path.join(retriedPath, ".wt-hook-ran"), "utf8")).toBe("pre-start");

    const rejectedAfter = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, worktreeSlug: "fail-after" },
    });
    expect(rejectedAfter.error).toContain("Paseo after-hook failed");
    expect(git(repository, ["branch", "--list", "team/fail-after"])).toBe("");
    await writeFile(path.join(repository, ".after-fixed"), "");
    const retriedAfter = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, worktreeSlug: "fail-after" },
    });
    expect(retriedAfter.error).toBeNull();
    const retriedAfterPath = retriedAfter.workspace!.workspaceDirectory;
    expect(git(retriedAfterPath, ["branch", "--show-current"])).toBe("team/fail-after");
    expect(await readFile(path.join(retriedAfterPath, ".wt-hook-ran"), "utf8")).toBe("pre-start");

    // Archive delegates removal to `wt remove` (run from repoRoot) AFTER Paseo writes refs/paseo/kept-commits/*.
    const retained = await client.archiveWorkspace(workspaceId);
    expect(retained).toMatchObject({
      error: null,
      removedDirectory: false,
      directoryLeftBehind: { path: worktreePath },
    });
    expect((await stat(worktreePath)).isDirectory()).toBe(true);
    const archived = await client.archiveWorkspace(workspaceId, undefined, { force: true });
    expect(archived.error).toBeNull();
    await expect(stat(worktreePath)).rejects.toMatchObject({ code: "ENOENT" });

    // Restart daemon and restore: delegates to `wt switch --path <recordedPath> <branch>`.
    await client.close();
    await daemon.close();
    daemon = await createTestPaseoDaemon({
      paseoHomeRoot: path.join(root, "state"),
      cleanup: false,
      pluginsEnabled: true,
      plugins: {
        "a-branch-transform": { source: "directory", path: transformPluginDir, enabled: true },
        worktrunk: { source: "directory", path: WORKTRUNK_EXAMPLE, enabled: true },
      },
    });
    client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
    await client.connect();

    await client.restoreWorkspace(workspaceId);
    expect(git(worktreePath, ["branch", "--show-current"])).toBe("team/feat-one");
    expect(await readFile(path.join(worktreePath, ".wt-hook-ran"), "utf8")).toBe("reopen");
    expect(await readPaseoWorktreeMetadata(worktreePath)).toMatchObject({
      worktreeManagerPluginId: "worktrunk",
      baseRefName: "release",
    });

    const events = (await readFile(wtLog, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(events).toEqual([
      expect.objectContaining({
        command: "switch",
        branch: "team/feat-one",
        base: "refs/heads/release",
        create: true,
      }),
      expect.objectContaining({
        command: "switch",
        branch: "main",
        action: "existing",
      }),
      expect.objectContaining({
        command: "switch",
        branch: "team/fail-pre-start",
        create: true,
      }),
      expect.objectContaining({
        command: "remove",
        cwd: repository,
        args: expect.arrayContaining([
          "remove",
          "--foreground",
          "--no-delete-branch",
          "--no-hooks",
          "--force",
        ]),
      }),
      expect.objectContaining({
        command: "switch",
        branch: "team/fail-pre-start",
        create: true,
      }),
      expect.objectContaining({ command: "switch", branch: "team/fail-after", create: true }),
      expect.objectContaining({
        command: "remove",
        target: path.join(path.dirname(repository), "repo.team-fail-after"),
      }),
      expect.objectContaining({ command: "switch", branch: "team/fail-after", create: true }),
      expect.objectContaining({
        command: "remove",
        cwd: repository,
        keptRefsCount: 1,
        args: expect.arrayContaining([
          "remove",
          "--foreground",
          "--no-delete-branch",
          "--yes",
          "--force",
        ]),
      }),
      expect.objectContaining({
        command: "switch",
        branch: "team/feat-one",
        create: false,
        explicitPath: expect.any(String),
      }),
    ]);
    expect(path.resolve(events.at(-1).explicitPath)).toBe(await realpath(worktreePath));
  } finally {
    if (previousBin === undefined) delete process.env.WORKTRUNK_BIN;
    else process.env.WORKTRUNK_BIN = previousBin;
    await client.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 90_000);

test("worktree manager supports decline fallback, rollback delegation, and disabled-plugin fallback on archive and restore", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-worktree-manager-fallback-"));
  const repository = await createRepo(path.join(root, "repo"));
  const eventsFile = path.join(root, "events.jsonl");

  const pluginDir = path.join(root, "custom-manager");
  await mkdir(pluginDir);
  await writeFile(
    path.join(pluginDir, "paseo-plugin.json"),
    JSON.stringify({ id: "custom-manager", requirements: { paseo: ">=0.17.0" } }),
  );
  await writeFile(
    path.join(pluginDir, "index.server.ts"),
    `import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import path from "node:path";

export default function contribute(server) {
  const removeManager = server.registerWorktreeManager({
    async create(request) {
      if (request.branch === "decline-me") return;
      const target = path.join(path.dirname(request.repoRoot), "managed-" + request.branch);
      execFileSync("git", ["worktree", "add", "-b", request.branch, target, request.baseRef], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      appendFileSync(${JSON.stringify(eventsFile)}, JSON.stringify({ op: "create", branch: request.branch, target }) + "\\n");
      return { type: "created", path: target };
    },
    async restore(request) {
      execFileSync("git", ["worktree", "add", "-b", "wrong-restore", request.path, "main"], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "restored", path: request.path };
    },
    async remove(request) {
      appendFileSync(${JSON.stringify(eventsFile)}, JSON.stringify({ op: "remove", reason: request.reason, path: request.path }) + "\\n");
      execFileSync("git", ["worktree", "remove", request.path, "--force"], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "removed" };
    },
  });
  const removeAfter = server.addHook("worktree.create.after", async ({ worktree }) => {
    if (worktree.branch === "abort-after") {
      throw new Error("rejected after creation");
    }
  });
  return () => {
    removeAfter();
    removeManager();
  };
}
`,
  );

  const daemon = await createTestPaseoDaemon({
    paseoHomeRoot: path.join(root, "state"),
    cleanup: false,
  });
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await client.connect();
    await client.patchDaemonConfig({ pluginsEnabled: true });
    expect((await client.installDirectoryPlugin(pluginDir)).status).toBe("running");

    // 1. Declining falls back cleanly to Paseo's built-in git worktree creation.
    const declined = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "decline-me" },
    });
    expect(declined.error).toBeNull();
    const declinedMeta = await readPaseoWorktreeMetadata(declined.workspace!.workspaceDirectory);
    expect(declinedMeta?.worktreeManagerPluginId).toBeUndefined();

    // 2. Failure in worktree.create.after rolls back through the manager's remove(reason: "rollback").
    const aborted = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "abort-after" },
    });
    expect(aborted.workspace).toBeNull();
    expect(aborted.error).toContain("rejected after creation");
    await expect(
      stat(path.join(path.dirname(repository), "managed-abort-after")),
    ).rejects.toMatchObject({
      code: "ENOENT",
    });

    // 3. Create a managed worktree, then disable the plugin: archive & restore fall back to Git.
    const managed = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "survive-disable" },
    });
    expect(managed.error).toBeNull();
    const managedPath = managed.workspace!.workspaceDirectory;
    await client.disablePlugin("custom-manager");

    const archived = await client.archiveWorkspace(managed.workspace!.id);
    expect(archived.error).toBeNull();
    await expect(stat(managedPath)).rejects.toMatchObject({ code: "ENOENT" });

    await client.enablePlugin("custom-manager");
    await expect(client.restoreWorkspace(managed.workspace!.id)).rejects.toThrow(
      "expected branch survive-disable",
    );
    await expect(stat(managedPath)).rejects.toMatchObject({ code: "ENOENT" });
    await client.disablePlugin("custom-manager");

    await client.restoreWorkspace(managed.workspace!.id);
    expect(git(managedPath, ["branch", "--show-current"])).toBe("survive-disable");
    // Re-enabling the plugin must not route removal of a Git-restored worktree back to the plugin.
    await client.enablePlugin("custom-manager");
    await client.archiveWorkspace(managed.workspace!.id);
    await expect(stat(managedPath)).rejects.toMatchObject({ code: "ENOENT" });

    const events = (await readFile(eventsFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(events).toEqual([
      expect.objectContaining({ op: "create", branch: "abort-after" }),
      expect.objectContaining({ op: "remove", reason: "rollback" }),
      expect.objectContaining({ op: "create", branch: "survive-disable" }),
      expect.objectContaining({ op: "remove", reason: "rollback" }),
    ]);
  } finally {
    await client.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 60_000);

test("worktree manager rejects pre-existing worktrees, detached HEAD, wrong repos, and non-worktree paths without modifying them", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-worktree-manager-guards-"));
  const repository = await createRepo(path.join(root, "repo"));
  const otherRepo = await createRepo(path.join(root, "other-repo"));

  // Pre-existing manual worktree the user created outside Paseo.
  const existingManual = path.join(root, "manual-existing");
  git(repository, ["worktree", "add", "-b", "manual-branch", existingManual, "main"]);

  const plainDir = path.join(root, "not-a-worktree");
  await mkdir(plainDir);

  const pluginDir = path.join(root, "bad-manager");
  await mkdir(pluginDir);
  await writeFile(
    path.join(pluginDir, "paseo-plugin.json"),
    JSON.stringify({ id: "bad-manager", requirements: { paseo: ">=0.17.0" } }),
  );
  await writeFile(
    path.join(pluginDir, "index.server.ts"),
    `import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export default function contribute(server) {
  return server.registerWorktreeManager({
    async create(request) {
      if (request.branch === "existing") {
        return { type: "created", path: ${JSON.stringify(existingManual)} };
      }
      if (request.branch === "plain-dir") {
        return { type: "created", path: ${JSON.stringify(plainDir)} };
      }
      if (request.branch === "other-repo") {
        const target = path.join(${JSON.stringify(root)}, "other-wt");
        execFileSync("git", ["worktree", "add", "-b", "other-wt", target, "main"], {
          cwd: ${JSON.stringify(otherRepo)},
          stdio: "pipe",
        });
        return { type: "created", path: target };
      }
      if (request.branch === "detached") {
        const target = path.join(${JSON.stringify(root)}, "detached-wt");
        execFileSync("git", ["worktree", "add", "--detach", target, "main"], {
          cwd: request.repoRoot,
          stdio: "pipe",
        });
        return { type: "created", path: target };
      }
      if (request.branch === "concurrent") {
        const root = path.dirname(request.repoRoot);
        const { writeFileSync, existsSync } = await import("node:fs");
        writeFileSync(path.join(root, "manager-started"), "");
        const deadline = Date.now() + 10_000;
        while (!existsSync(path.join(root, "reject-manager"))) {
          if (Date.now() > deadline) throw new Error("test did not release manager");
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        throw new Error("manager rejected checkout");
      }
      if (request.branch === "relative") {
        return { type: "created", path: "relative/path" };
      }
      if (request.branch === "ancestor") {
        return { type: "created", path: path.dirname(request.repoRoot) };
      }
      return;
    },
  });
}
`,
  );

  const daemon = await createTestPaseoDaemon();
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await client.connect();
    await client.patchDaemonConfig({ pluginsEnabled: true });
    expect((await client.installDirectoryPlugin(pluginDir)).status).toBe("running");

    const cases: Array<[string, string]> = [
      ["existing", "already-existing worktree"],
      ["plain-dir", "did not create a Git worktree"],
      ["other-repo", "outside the repository"],
      ["detached", "detached HEAD"],
      ["relative", "Plugin bad-manager worktree.create failed: The returned path is relative"],
      [
        "ancestor",
        "Plugin bad-manager worktree.create failed: The returned path is an ancestor of the repository",
      ],
    ];
    for (const [branchName, expectedError] of cases) {
      const created = await client.createWorkspace({
        source: { kind: "worktree", cwd: repository, branchName },
      });
      expect(created.workspace).toBeNull();
      expect(created.error).toContain(expectedError);
    }

    // The pre-existing manual worktree must stay untouched and un-owned by Paseo.
    expect(await readPaseoWorktreeMetadata(existingManual)).toBeNull();
    expect((await stat(existingManual)).isDirectory()).toBe(true);
    // The newly created detached worktree failed adoption and must be rolled back cleanly.
    await expect(stat(path.join(root, "detached-wt"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(git(repository, ["worktree", "list", "--porcelain"])).not.toContain("detached-wt");
    const pending = client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "concurrent" },
    });
    const managerStarted = expect
      .poll(
        () =>
          stat(path.join(root, "manager-started")).then(
            () => true,
            () => false,
          ),
        { timeout: 10_000 },
      )
      .toBe(true);
    await Promise.race([
      managerStarted,
      pending.then(({ error }) => {
        throw new Error(`Worktree creation finished before the manager was released: ${error}`);
      }),
    ]);
    const concurrent = path.join(root, "concurrent-manual");
    git(repository, ["worktree", "add", "-b", "concurrent", concurrent, "main"]);
    await writeFile(path.join(concurrent, "local.txt"), "uncommitted work");
    await writeFile(path.join(root, "reject-manager"), "");
    const rejected = await pending;
    expect(rejected.workspace).toBeNull();
    expect(rejected.error).toContain("manager rejected checkout");
    expect(await readFile(path.join(concurrent, "local.txt"), "utf8")).toBe("uncommitted work");
    expect(git(concurrent, ["branch", "--show-current"])).toBe("concurrent");
  } finally {
    await client.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 60_000);

test("worktree manager rejects duplicate registration and fails removal when the directory remains on disk", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-worktree-manager-edge-"));
  const repository = await createRepo(path.join(root, "repo"));

  const dupPluginDir = path.join(root, "dup-manager");
  await mkdir(dupPluginDir);
  await writeFile(
    path.join(dupPluginDir, "paseo-plugin.json"),
    JSON.stringify({ id: "dup-manager", requirements: { paseo: ">=0.17.0" } }),
  );
  await writeFile(
    path.join(dupPluginDir, "index.server.ts"),
    `export default function contribute(server) {
  server.registerWorktreeManager({ async create() {} });
  server.registerWorktreeManager({ async create() {} });
  return () => {};
}
`,
  );

  const leakyRemoveDir = path.join(root, "leaky-remove");
  await mkdir(leakyRemoveDir);
  await writeFile(
    path.join(leakyRemoveDir, "paseo-plugin.json"),
    JSON.stringify({ id: "leaky-remove", requirements: { paseo: ">=0.17.0" } }),
  );
  await writeFile(
    path.join(leakyRemoveDir, "index.server.ts"),
    `import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export default function contribute(server) {
  return server.registerWorktreeManager({
    async create(request) {
      const target = path.join(path.dirname(request.repoRoot), "leaky-" + request.branch);
      execFileSync("git", ["worktree", "add", "-b", request.branch, target, request.baseRef], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "created", path: target };
    },
    async remove({ branch }) {
      if (branch === "remove-throws") throw new Error("Remove failed before touching the checkout");
      return { type: "removed" };
    },
  });
}
`,
  );

  const daemon = await createTestPaseoDaemon();
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await client.connect();
    await client.patchDaemonConfig({ pluginsEnabled: true });

    await expect(client.installDirectoryPlugin(dupPluginDir)).rejects.toThrow(
      "Plugin already registered a worktree manager",
    );

    expect((await client.installDirectoryPlugin(leakyRemoveDir)).status).toBe("running");
    for (const branchName of ["still-here", "remove-throws"]) {
      const created = await client.createWorkspace({
        source: { kind: "worktree", cwd: repository, branchName },
      });
      expect(created.error).toBeNull();
      const worktreePath = created.workspace!.workspaceDirectory;

      const archived = await client.archiveWorkspace(created.workspace!.id);
      expect(archived.error).toBeNull();
      expect((await stat(worktreePath)).isDirectory()).toBe(true);
    }
  } finally {
    await client.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 60_000);

// Two daemon starts, four archives, and two restores. On Windows CI this takes 18 to 46 seconds
// and went over 60 on a slow runner, so it gets the same budget as the worktrunk journey above.
test("untrusted workspaces pass untrusted=true to worktree manager remove and restore, and worktrunk skips hooks", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-worktrunk-untrusted-"));
  const repository = await createRepo(path.join(root, "repo"));
  const wtLog = path.join(root, "wt-log.jsonl");
  const fakeWt = await createFakeWorktrunkCli(root, wtLog);
  const previousBin = process.env.WORKTRUNK_BIN;
  process.env.WORKTRUNK_BIN = fakeWt;

  const stateDir = path.join(root, "state");
  let daemon = await createTestPaseoDaemon({
    paseoHomeRoot: stateDir,
    cleanup: false,
  });
  let client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await client.connect();
    await client.patchDaemonConfig({ pluginsEnabled: true });
    expect((await client.installDirectoryPlugin(WORKTRUNK_EXAMPLE)).status).toBe("running");

    git(repository, ["branch", "existing-topic"]);
    git(repository, ["commit", "--allow-empty", "-m", "advance main"]);
    const collision = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "existing-topic" },
    });
    expect(collision.error).toBeNull();
    const collisionPath = collision.workspace!.workspaceDirectory;
    expect(git(collisionPath, ["branch", "--show-current"])).not.toBe("existing-topic");
    expect(git(collisionPath, ["rev-parse", "HEAD"])).toBe(
      git(repository, ["rev-parse", "existing-topic"]),
    );
    await client.archiveWorkspace(collision.workspace!.id);

    const remote = await createRepo(path.join(root, "remote"));
    git(repository, ["remote", "add", "origin", remote]);
    git(repository, ["fetch", "origin", "main"]);
    const cached = git(repository, ["rev-parse", "refs/remotes/origin/main"]);
    git(remote, ["commit", "--allow-empty", "-m", "advance remote main"]);
    const remoteTip = git(remote, ["rev-parse", "HEAD"]);
    expect(cached).not.toBe(remoteTip);

    const created = await client.createWorkspace({
      source: {
        kind: "worktree",
        cwd: repository,
        action: "branch-off",
        baseBranch: "refs/remotes/origin/main",
        branchName: "fork-pr-branch",
      },
    });
    expect(created.error).toBeNull();
    const workspaceId = created.workspace!.id;
    const worktreePath = created.workspace!.workspaceDirectory;

    expect(git(worktreePath, ["rev-parse", "HEAD"])).toBe(remoteTip);

    // Mark the persisted workspace record as originating from an untrusted fork PR and reload daemon.
    await client.close();
    await daemon.close();
    const database = openTestWorkspaceDatabase(path.join(daemon.paseoHome, "paseo.db"));
    try {
      const workspaces = createTestWorkspaceRegistry({ paseoHome: daemon.paseoHome, database });
      await workspaces.initialize();
      const record = await workspaces.get(workspaceId);
      await workspaces.upsert({
        ...record!,
        untrustedSource: {
          kind: "change_request",
          forge: "github",
          number: 42,
          headRepository: "fork-owner/repo",
        },
      });
    } finally {
      database.close();
    }

    daemon = await createTestPaseoDaemon({
      paseoHomeRoot: stateDir,
      cleanup: false,
      pluginsEnabled: true,
      plugins: {
        worktrunk: { source: "directory", path: WORKTRUNK_EXAMPLE, enabled: true },
      },
    });
    client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
    await client.connect();

    const retained = await client.archiveWorkspace(workspaceId);
    expect(retained).toMatchObject({
      error: null,
      removedDirectory: false,
      directoryLeftBehind: { path: worktreePath },
    });
    expect((await stat(worktreePath)).isDirectory()).toBe(true);
    const archived = await client.archiveWorkspace(workspaceId, undefined, { force: true });
    expect(archived.error).toBeNull();
    await expect(stat(worktreePath)).rejects.toMatchObject({ code: "ENOENT" });

    await client.restoreWorkspace(workspaceId);
    expect(git(worktreePath, ["branch", "--show-current"])).toBe("fork-pr-branch");

    const events = (await readFile(wtLog, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { command: string; cwd: string; args: string[] });
    const removeEvent = events.find((event) => event.command === "remove");
    expect(removeEvent).toBeDefined();
    expect(removeEvent!.cwd).toBe(repository);
    expect(removeEvent!.args).toContain("--no-hooks");
    expect(removeEvent!.args).not.toContain("--yes");

    const restoreEvent = events.at(-1);
    expect(restoreEvent?.command).toBe("switch");
    expect(restoreEvent?.args).toContain("--no-hooks");
    expect(restoreEvent?.args).not.toContain("--yes");

    // Sibling workspace created on a subdirectory of the same unapproved fork checkout must also
    // skip hooks on both last-sibling archive and subsequent restore.
    const subDir = path.join(worktreePath, "packages", "sub");
    await mkdir(subDir, { recursive: true });
    await writeFile(path.join(subDir, "README.md"), "sub");
    git(worktreePath, ["add", "packages/sub/README.md"]);
    git(worktreePath, ["commit", "-m", "add subpackage"]);
    const siblingCreated = await client.createWorkspace({
      source: { kind: "directory", path: subDir },
    });
    expect(siblingCreated.error).toBeNull();
    const siblingId = siblingCreated.workspace!.id;

    expect((await client.archiveWorkspace(workspaceId)).error).toBeNull();
    expect((await stat(worktreePath)).isDirectory()).toBe(true);

    expect((await client.archiveWorkspace(siblingId, undefined, { force: true })).error).toBeNull();
    await expect(stat(worktreePath)).rejects.toMatchObject({ code: "ENOENT" });

    await client.restoreWorkspace(siblingId);
    expect(git(worktreePath, ["branch", "--show-current"])).toBe("fork-pr-branch");

    const allEvents = (await readFile(wtLog, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { command: string; cwd: string; args: string[] });
    const siblingEvents = allEvents.slice(events.length);
    const siblingRemoveEvent = siblingEvents.find((event) => event.command === "remove");
    expect(siblingRemoveEvent).toBeDefined();
    expect(siblingRemoveEvent!.args).toContain("--no-hooks");
    expect(siblingRemoveEvent!.args).not.toContain("--yes");
    const siblingRestoreEvent = siblingEvents.at(-1);
    expect(siblingRestoreEvent?.command).toBe("switch");
    expect(siblingRestoreEvent?.args).toContain("--no-hooks");
    expect(siblingRestoreEvent?.args).not.toContain("--yes");
  } finally {
    if (previousBin === undefined) delete process.env.WORKTRUNK_BIN;
    else process.env.WORKTRUNK_BIN = previousBin;
    await client.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 90_000);

test("concurrent restores across two daemon clients wait for the in-flight manager restore and share its failure", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-worktree-restore-race-"));
  const repository = await createRepo(path.join(root, "repo"));
  const dirCreatedMarker = path.join(root, "restore-dir-created");
  const releaseMarker = path.join(root, "release-restore");
  const allowSucceedMarker = path.join(root, "allow-restore-succeed");

  const pluginDir = path.join(root, "slow-restore-manager");
  await mkdir(pluginDir);
  await writeFile(
    path.join(pluginDir, "paseo-plugin.json"),
    JSON.stringify({ id: "slow-restore-manager", requirements: { paseo: ">=0.17.0" } }),
  );
  await writeFile(
    path.join(pluginDir, "index.server.ts"),
    `import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

export default function contribute(server) {
  return server.registerWorktreeManager({
    async create(request) {
      const target = path.join(path.dirname(request.repoRoot), "managed-" + request.branch);
      execFileSync("git", ["worktree", "add", "-b", request.branch, target, request.baseRef], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "created", path: target };
    },
    async remove(request) {
      execFileSync("git", ["worktree", "remove", request.path, "--force"], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "removed" };
    },
    async restore(request) {
      if (request.target.type !== "branch") return;
      execFileSync("git", ["worktree", "add", request.path, request.target.branch], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      if (!existsSync(${JSON.stringify(allowSucceedMarker)})) {
        writeFileSync(${JSON.stringify(dirCreatedMarker)}, "ready");
        const deadline = Date.now() + 15_000;
        while (!existsSync(${JSON.stringify(releaseMarker)})) {
          if (Date.now() > deadline) throw new Error("test did not release restore");
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        execFileSync("git", ["worktree", "remove", request.path, "--force"], {
          cwd: request.repoRoot,
          stdio: "pipe",
        });
        throw new Error("restore setup failed");
      }
      return { type: "restored", path: request.path };
    },
  });
}
`,
  );

  const daemon = await createTestPaseoDaemon();
  const client1 = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  const client2 = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await Promise.all([client1.connect(), client2.connect()]);
    await client1.patchDaemonConfig({ pluginsEnabled: true });
    expect((await client1.installDirectoryPlugin(pluginDir)).status).toBe("running");

    const created = await client1.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "race-branch" },
    });
    expect(created.error).toBeNull();
    const workspaceId = created.workspace!.id;
    const worktreePath = created.workspace!.workspaceDirectory;

    const archived = await client1.archiveWorkspace(workspaceId);
    expect(archived.error).toBeNull();
    await expect(stat(worktreePath)).rejects.toMatchObject({ code: "ENOENT" });

    // Start first restore and wait until the worktree directory exists on disk while setup is still paused.
    const firstRestore = client1.restoreWorkspace(workspaceId);
    await expect
      .poll(
        () =>
          stat(dirCreatedMarker).then(
            () => true,
            () => false,
          ),
        { timeout: 10_000 },
      )
      .toBe(true);
    expect((await stat(worktreePath)).isDirectory()).toBe(true);

    // Second client restores while the first is still running: must wait instead of prematurely unarchiving.
    let secondSettled = false;
    const secondRestore = client2.restoreWorkspace(workspaceId);
    void secondRestore.then(
      () => {
        secondSettled = true;
        return undefined;
      },
      () => {
        secondSettled = true;
        return undefined;
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(secondSettled).toBe(false);

    // Release the first restore to fail and roll back its partial directory: both callers must reject.
    await writeFile(releaseMarker, "go");
    await expect(firstRestore).rejects.toThrow("restore setup failed");
    await expect(secondRestore).rejects.toThrow("restore setup failed");
    await expect(stat(worktreePath)).rejects.toMatchObject({ code: "ENOENT" });

    // Workspace remains archived and can be restored cleanly on retry.
    const recovery = await client1.inspectWorkspaceRecovery(workspaceId);
    expect(recovery.kind).toBe("recoverable");
    await writeFile(allowSucceedMarker, "ok");
    await client1.restoreWorkspace(workspaceId);
    expect(git(worktreePath, ["branch", "--show-current"])).toBe("race-branch");
  } finally {
    await client1.close();
    await client2.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 60_000);

interface PausedCliArchiveFixture {
  client: DaemonClient;
  workspaceId: string;
  worktreePath: string;
  releaseRemoval: () => Promise<void>;
}

async function withPausedCliArchive(check: (fixture: PausedCliArchiveFixture) => Promise<void>) {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-worktree-cli-archive-race-"));
  const repository = await createRepo(path.join(root, "repo"));
  const removeStartedMarker = path.join(root, "remove-started");
  const releaseRemoveMarker = path.join(root, "release-remove");

  const pluginDir = path.join(root, "slow-remove-manager");
  await mkdir(pluginDir);
  await writeFile(
    path.join(pluginDir, "paseo-plugin.json"),
    JSON.stringify({ id: "slow-remove-manager", requirements: { paseo: ">=0.17.0" } }),
  );
  await writeFile(
    path.join(pluginDir, "index.server.ts"),
    `import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";

export default function contribute(server) {
  return server.registerWorktreeManager({
    async create(request) {
      const target = path.join(path.dirname(request.repoRoot), "managed-" + request.branch);
      execFileSync("git", ["worktree", "add", "-b", request.branch, target, request.baseRef], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "created", path: target };
    },
    async remove(request) {
      writeFileSync(${JSON.stringify(removeStartedMarker)}, "paused");
      const deadline = Date.now() + 15_000;
      while (!existsSync(${JSON.stringify(releaseRemoveMarker)})) {
        if (Date.now() > deadline) throw new Error("test did not release remove");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      execFileSync("git", ["worktree", "remove", request.path, "--force"], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "removed" };
    },
    async restore(request) {
      if (request.target.type !== "branch") return;
      execFileSync("git", ["worktree", "add", request.path, request.target.branch], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "restored", path: request.path };
    },
  });
}
`,
  );

  const daemon = await createTestPaseoDaemon();
  const client1 = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  const client2 = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await Promise.all([client1.connect(), client2.connect()]);
    await client1.patchDaemonConfig({ pluginsEnabled: true });
    expect((await client1.installDirectoryPlugin(pluginDir)).status).toBe("running");

    const created = await client1.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "cli-race-branch" },
    });
    expect(created.error).toBeNull();
    const workspaceId = created.workspace!.id;
    const worktreePath = created.workspace!.workspaceDirectory;

    // Client 1 starts a CLI worktree archive (scope: "worktree"); pause inside manager.remove after the record is archived.
    const cliArchive = client1.archivePaseoWorktree({ worktreePath, scope: "worktree" });
    await expect
      .poll(
        () =>
          stat(removeStartedMarker).then(
            () => true,
            () => false,
          ),
        { timeout: 10_000 },
      )
      .toBe(true);

    async function releaseRemoval() {
      await writeFile(releaseRemoveMarker, "go");
      expect((await cliArchive).success).toBe(true);
    }
    await check({ client: client2, workspaceId, worktreePath, releaseRemoval });
  } finally {
    await client1.close();
    await client2.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

// Open and restore can reach the checkout lock in either order. A restore that wins
// would recreate the directory before open can observe its removal.
test("open reports the missing directory after CLI worktree removal", async () => {
  await withPausedCliArchive(async ({ client, worktreePath, releaseRemoval }) => {
    const open = client.openProject(worktreePath);
    await releaseRemoval();
    expect(await open).toMatchObject({ workspace: null, errorCode: "directory_not_found" });
  });
}, 60_000);

test("restore recreates the branch after CLI worktree removal", async () => {
  await withPausedCliArchive(async ({ client, workspaceId, worktreePath, releaseRemoval }) => {
    const restore = client.restoreWorkspace(workspaceId);
    await releaseRemoval();
    await restore;
    expect((await stat(worktreePath)).isDirectory()).toBe(true);
    expect(git(worktreePath, ["branch", "--show-current"])).toBe("cli-race-branch");
  });
}, 60_000);

test("git fallback restore clears manager ownership across sibling workspaces sharing a checkout", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-worktree-sibling-owner-"));
  const repository = await createRepo(path.join(root, "repo"));
  await mkdir(path.join(repository, "packages", "sub"), { recursive: true });
  await writeFile(path.join(repository, "packages", "sub", "README.md"), "sub");
  git(repository, ["add", "."]);
  git(repository, ["commit", "-m", "add subpackage"]);
  const removeCallsFile = path.join(root, "remove-calls.log");

  const pluginDir = path.join(root, "owner-tracking-manager");
  await mkdir(pluginDir);
  await writeFile(
    path.join(pluginDir, "paseo-plugin.json"),
    JSON.stringify({ id: "owner-tracking-manager", requirements: { paseo: ">=0.17.0" } }),
  );
  await writeFile(
    path.join(pluginDir, "index.server.ts"),
    `import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import path from "node:path";

export default function contribute(server) {
  return server.registerWorktreeManager({
    async create(request) {
      const target = path.join(path.dirname(request.repoRoot), "managed-" + request.branch);
      execFileSync("git", ["worktree", "add", "-b", request.branch, target, request.baseRef], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "created", path: target };
    },
    async remove(request) {
      appendFileSync(${JSON.stringify(removeCallsFile)}, request.path + "\\n");
      execFileSync("git", ["worktree", "remove", request.path, "--force"], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "removed" };
    },
  });
}
`,
  );

  const daemon = await createTestPaseoDaemon();
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await client.connect();
    await client.patchDaemonConfig({ pluginsEnabled: true });
    expect((await client.installDirectoryPlugin(pluginDir)).status).toBe("running");

    const created = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "shared-checkout" },
    });
    expect(created.error).toBeNull();
    const firstWorkspaceId = created.workspace!.id;
    const worktreePath = created.workspace!.workspaceDirectory;

    // Create a second workspace on a subdirectory of the same managed checkout, sharing ownership.
    const secondCreated = await client.createWorkspace({
      source: { kind: "directory", path: path.join(worktreePath, "packages", "sub") },
    });
    expect(secondCreated.error).toBeNull();
    const secondWorkspaceId = secondCreated.workspace!.id;

    // Persist the same manager owner on both records, disable the plugin, archive both, and restore via Git fallback.
    await client.disablePlugin("owner-tracking-manager");
    const archived = await client.archivePaseoWorktree({ worktreePath, scope: "worktree" });
    expect(archived.success).toBe(true);
    await expect(stat(worktreePath)).rejects.toMatchObject({ code: "ENOENT" });

    // First restore recreates via Git fallback; second restore joins the existing checkout.
    await client.restoreWorkspace(firstWorkspaceId);
    await client.restoreWorkspace(secondWorkspaceId);
    expect((await stat(worktreePath)).isDirectory()).toBe(true);

    // Re-enable the plugin and archive both workspaces: neither should invoke the former manager's remove.
    await client.enablePlugin("owner-tracking-manager");
    expect((await client.archiveWorkspace(firstWorkspaceId)).error).toBeNull();
    expect((await client.archiveWorkspace(secondWorkspaceId)).error).toBeNull();
    await expect(stat(worktreePath)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(removeCallsFile, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await client.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 60_000);

test("undo after a restore queued behind a running archive still cancels before checkout removal", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-worktree-restore-undo-race-"));
  const repository = await createRepo(path.join(root, "repo"));
  const teardownStartedMarker = path.join(root, "teardown-started");
  const releaseTeardownMarker = path.join(root, "release-teardown");
  const teardownScript = path.join(root, "wait-teardown.mjs");
  await writeFile(
    teardownScript,
    `import { existsSync, writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(teardownStartedMarker)}, "paused");
const deadline = Date.now() + 15_000;
while (!existsSync(${JSON.stringify(releaseTeardownMarker)})) {
  if (Date.now() > deadline) throw new Error("test did not release teardown");
  await new Promise((resolve) => setTimeout(resolve, 20));
}
`,
  );
  await writeFile(
    path.join(repository, "paseo.json"),
    JSON.stringify({
      worktree: {
        teardown: [`node "${teardownScript}"`],
      },
    }),
  );
  git(repository, ["add", "paseo.json"]);
  git(repository, ["commit", "-m", "add teardown hook"]);

  const daemon = await createTestPaseoDaemon();
  const client1 = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  const client2 = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await Promise.all([client1.connect(), client2.connect()]);
    const created = await client1.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "undo-race-branch" },
    });
    expect(created.error).toBeNull();
    const workspaceId = created.workspace!.id;
    const worktreePath = created.workspace!.workspaceDirectory;
    const uncommittedFile = path.join(worktreePath, "uncommitted.txt");
    await writeFile(uncommittedFile, "keep-me");

    const archivePromise = client1.archiveWorkspace(workspaceId);
    await expect
      .poll(
        () =>
          stat(teardownStartedMarker).then(
            () => true,
            () => false,
          ),
        { timeout: 10_000 },
      )
      .toBe(true);

    // Send Restore, then Undo while teardown is still running.
    const restorePromise = client2.restoreWorkspace(workspaceId);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const undoPromise = client1.undoWorkspaceArchive(workspaceId);
    await new Promise((resolve) => setTimeout(resolve, 100));

    await writeFile(releaseTeardownMarker, "go");
    const archiveResult = await archivePromise;
    expect(archiveResult.canceled).toBe(true);
    await Promise.all([restorePromise, undoPromise]);

    expect(await readFile(uncommittedFile, "utf8")).toBe("keep-me");
  } finally {
    await client1.close();
    await client2.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 60_000);

test("worktree manager rejects nested and enclosing secondary worktrees without deleting existing work", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-worktree-nested-reject-"));
  const repository = await createRepo(path.join(root, "repo"));
  const worktreesBase = path.join(root, "wt-layout");

  const pluginDir = path.join(root, "nested-layout-manager");
  await mkdir(pluginDir);
  await writeFile(
    path.join(pluginDir, "paseo-plugin.json"),
    JSON.stringify({ id: "nested-layout-manager", requirements: { paseo: ">=0.17.0" } }),
  );
  await writeFile(
    path.join(pluginDir, "index.server.ts"),
    `import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export default function contribute(server) {
  return server.registerWorktreeManager({
    async create(request) {
      let target;
      if (request.branch === "team") {
        target = path.join(${JSON.stringify(worktreesBase)}, "team");
      } else if (request.branch === "topic") {
        target = path.join(${JSON.stringify(worktreesBase)}, "team", "topic");
      } else if (request.branch === "inner") {
        target = path.join(${JSON.stringify(worktreesBase)}, "outer", "inner");
      } else if (request.branch === "outer") {
        target = path.join(${JSON.stringify(worktreesBase)}, "outer");
        const staged = path.join(${JSON.stringify(worktreesBase)}, "outer-staged");
        execFileSync("git", ["worktree", "add", "-b", request.branch, staged, request.baseRef], {
          cwd: request.repoRoot,
          stdio: "pipe",
        });
        fs.cpSync(staged, target, { recursive: true, force: true });
        fs.rmSync(staged, { recursive: true, force: true });
        execFileSync("git", ["worktree", "repair", target], {
          cwd: request.repoRoot,
          stdio: "pipe",
        });
        return { type: "created", path: target };
      } else {
        return;
      }
      execFileSync("git", ["worktree", "add", "-b", request.branch, target, request.baseRef], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "created", path: target };
    },
    async remove(request) {
      execFileSync("git", ["worktree", "remove", request.path, "--force"], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "removed" };
    },
  });
}
`,
  );

  const daemon = await createTestPaseoDaemon();
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await client.connect();
    await client.patchDaemonConfig({ pluginsEnabled: true });
    expect((await client.installDirectoryPlugin(pluginDir)).status).toBe("running");

    // 1. Reject creating a secondary worktree nested inside an existing secondary worktree.
    const team = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "team" },
    });
    expect(team.error).toBeNull();
    const teamPath = team.workspace!.workspaceDirectory;
    await writeFile(path.join(teamPath, "team-dirty.txt"), "team-work");

    const nested = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "topic" },
    });
    expect(nested.error).toContain("nested inside an existing worktree");
    await expect(stat(path.join(teamPath, "topic"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(path.join(teamPath, "team-dirty.txt"), "utf8")).toBe("team-work");

    // 2. Reject creating a worktree enclosing an existing worktree without deleting the inner worktree.
    const inner = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "inner" },
    });
    expect(inner.error).toBeNull();
    const innerPath = inner.workspace!.workspaceDirectory;
    await writeFile(path.join(innerPath, "inner-dirty.txt"), "inner-work");

    const outer = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "outer" },
    });
    expect(outer.error).toContain("enclosing an existing worktree");
    expect(await readFile(path.join(innerPath, "inner-dirty.txt"), "utf8")).toBe("inner-work");
  } finally {
    await client.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 60_000);

async function addNestedGitContent(checkout: string, dependency: string, middle: string) {
  await writeFile(path.join(checkout, ".gitignore"), ".build/\n");
  const checkouts = path.join(checkout, ".build", "checkouts");
  await mkdir(checkouts, { recursive: true });
  git(checkout, ["clone", dependency, path.join(checkouts, "dependency")]);
  git(checkout, ["-c", "protocol.file.allow=always", "submodule", "add", middle, "middle"]);
  git(checkout, [
    "-c",
    "protocol.file.allow=always",
    "submodule",
    "update",
    "--init",
    "--recursive",
  ]);
  expect((await stat(path.join(checkout, "middle", "leaf", "README.md"))).isFile()).toBe(true);
}

test("built-in archive removes the worktree with dependency clones and recursive submodules", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-built-in-archive-"));
  const daemon = await createTestPaseoDaemon();
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    const repository = await createRepo(path.join(root, "repo"));
    const leaf = await createRepo(path.join(root, "leaf"));
    const middle = await createRepo(path.join(root, "middle"));
    git(middle, ["-c", "protocol.file.allow=always", "submodule", "add", leaf, "leaf"]);
    git(middle, ["commit", "-am", "Add leaf submodule"]);

    await client.connect();
    const created = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "built-in" },
    });
    expect(created.error).toBeNull();
    const checkout = created.workspace!.workspaceDirectory;
    await addNestedGitContent(checkout, leaf, middle);

    const archived = await client.archiveWorkspace(created.workspace!.id, undefined, {
      force: true,
    });
    expect(archived.error).toBeNull();
    await expect(stat(checkout)).rejects.toMatchObject({ code: "ENOENT" });
    expect(git(repository, ["worktree", "list", "--porcelain"])).not.toContain(
      "refs/heads/built-in",
    );
  } finally {
    await client.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 60_000);

test("archive and rollback refuse to delete a worktree containing a live nested Git worktree", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-worktree-nested-delete-guard-"));
  const repository = await createRepo(path.join(root, "repo"));
  const detachedCreatedMarker = path.join(root, "detached-created");
  const releaseDetachedMarker = path.join(root, "release-detached");
  const removeCallsFile = path.join(root, "remove-calls.log");

  const pluginDir = path.join(root, "nested-delete-guard-manager");
  await mkdir(pluginDir);
  await writeFile(
    path.join(pluginDir, "paseo-plugin.json"),
    JSON.stringify({ id: "nested-delete-guard-manager", requirements: { paseo: ">=0.17.0" } }),
  );
  await writeFile(
    path.join(pluginDir, "index.server.ts"),
    `import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";

export default function contribute(server) {
  return server.registerWorktreeManager({
    async create(request) {
      const target = path.join(path.dirname(request.repoRoot), "managed-" + request.branch);
      if (request.branch === "detached-outer") {
        execFileSync("git", ["worktree", "add", "--detach", target, request.baseRef], {
          cwd: request.repoRoot,
          stdio: "pipe",
        });
        writeFileSync(${JSON.stringify(detachedCreatedMarker)}, target);
        const deadline = Date.now() + 15_000;
        while (!existsSync(${JSON.stringify(releaseDetachedMarker)})) {
          if (Date.now() > deadline) throw new Error("test did not release detached create");
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        return { type: "created", path: target };
      }
      execFileSync("git", ["worktree", "add", "-b", request.branch, target, request.baseRef], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "created", path: target };
    },
    async remove(request) {
      appendFileSync(${JSON.stringify(removeCallsFile)}, request.path + "\\n");
      execFileSync("git", ["worktree", "remove", request.path, "--force"], {
        cwd: request.repoRoot,
        stdio: "pipe",
      });
      return { type: "removed" };
    },
  });
}
`,
  );

  const daemon = await createTestPaseoDaemon();
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  try {
    await client.connect();
    await client.patchDaemonConfig({ pluginsEnabled: true });
    expect((await client.installDirectoryPlugin(pluginDir)).status).toBe("running");

    // 1. Archive of outer worktree must preserve a live nested Git worktree that Paseo does not track.
    const created = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "outer-archive" },
    });
    expect(created.error).toBeNull();
    const outerPath = created.workspace!.workspaceDirectory;
    const nestedArchivePath = path.join(outerPath, "untracked-nested");
    git(repository, ["worktree", "add", "-b", "untracked-nested", nestedArchivePath]);
    const nestedArchiveFile = path.join(nestedArchivePath, "uncommitted.txt");
    await writeFile(nestedArchiveFile, "keep-archive-nested");

    const archived = await client.archiveWorkspace(created.workspace!.id);
    expect(archived.error).toBeNull();
    expect(await readFile(nestedArchiveFile, "utf8")).toBe("keep-archive-nested");
    await expect(readFile(removeCallsFile, "utf8")).rejects.toMatchObject({ code: "ENOENT" });

    // 2. Rollback of a failed create must preserve a nested Git worktree added while create paused.
    const detachedCreate = client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "detached-outer" },
    });
    await expect
      .poll(
        () =>
          stat(detachedCreatedMarker).then(
            () => true,
            () => false,
          ),
        { timeout: 10_000 },
      )
      .toBe(true);
    const detachedOuterPath = await readFile(detachedCreatedMarker, "utf8");
    const nestedRollbackPath = path.join(detachedOuterPath, "nested-during-create");
    git(repository, ["worktree", "add", "-b", "nested-during-create", nestedRollbackPath]);
    const nestedRollbackFile = path.join(nestedRollbackPath, "uncommitted.txt");
    await writeFile(nestedRollbackFile, "keep-rollback-nested");

    await writeFile(releaseDetachedMarker, "go");
    const detachedResult = await detachedCreate;
    expect(detachedResult.error).toContain("detached HEAD");
    expect(detachedResult.error).toContain("contains nested Git worktree");
    expect(await readFile(nestedRollbackFile, "utf8")).toBe("keep-rollback-nested");
    await expect(readFile(removeCallsFile, "utf8")).rejects.toMatchObject({ code: "ENOENT" });

    // 3. Archive of repo A's worktree must preserve a nested linked worktree belonging to another repo B.
    const otherRepo = await createRepo(path.join(root, "repo-b"));
    const crossRepoOuter = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "cross-repo-outer" },
    });
    expect(crossRepoOuter.error).toBeNull();
    const crossRepoOuterPath = crossRepoOuter.workspace!.workspaceDirectory;
    const otherRepoNestedPath = path.join(crossRepoOuterPath, "repo-b-nested");
    git(otherRepo, ["worktree", "add", "-b", "other-nested", otherRepoNestedPath]);
    const otherRepoDirtyFile = path.join(otherRepoNestedPath, "uncommitted.txt");
    await writeFile(otherRepoDirtyFile, "keep-repo-b");

    const crossRepoArchived = await client.archiveWorkspace(crossRepoOuter.workspace!.id);
    expect(crossRepoArchived.error).toBeNull();
    expect(await readFile(otherRepoDirtyFile, "utf8")).toBe("keep-repo-b");
    await expect(readFile(removeCallsFile, "utf8")).rejects.toMatchObject({ code: "ENOENT" });

    const middle = await createRepo(path.join(root, "middle"));
    git(middle, ["-c", "protocol.file.allow=always", "submodule", "add", otherRepo, "leaf"]);
    git(middle, ["commit", "-am", "Add leaf submodule"]);
    const managed = await client.createWorkspace({
      source: { kind: "worktree", cwd: repository, branchName: "nested-content" },
    });
    expect(managed.error).toBeNull();
    const checkout = managed.workspace!.workspaceDirectory;
    await addNestedGitContent(checkout, otherRepo, middle);

    const archivedWithContent = await client.archiveWorkspace(managed.workspace!.id, undefined, {
      force: true,
    });
    expect(archivedWithContent.error).toBeNull();
    expect(path.normalize((await readFile(removeCallsFile, "utf8")).trim())).toBe(
      path.normalize(checkout),
    );
    await expect(stat(checkout)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await client.close();
    await daemon.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 60_000);

test("keeps explicitly selected project boundaries and provider identity across daemon restarts", async () => {
  const temp = await realpath(await mkdtemp(path.join(tmpdir(), "paseo-vcs-selection-")));
  const plugin = path.join(temp, "plugin"),
    repo = path.join(temp, "repo"),
    home = path.join(temp, "home");
  const a = path.join(repo, "first"),
    b = path.join(repo, "second"),
    sub = path.join(a, "src");
  await Promise.all([plugin, b, sub].map((dir) => mkdir(dir, { recursive: true })));
  git(repo, ["init", "--quiet"]);
  await writeFile(
    path.join(plugin, "paseo-plugin.json"),
    JSON.stringify({ id: "scoped-vcs", name: "Scoped VCS", requirements: { paseo: ">=0.20.3" } }),
  );
  await writeFile(
    path.join(plugin, "index.server.ts"),
    `
    import path from "node:path";
    export default function contribute(server) {
      server.registerForge({
        getCurrentPullRequest({cwd,head}) {
          if(path.basename(cwd)!==head) throw new Error("Forge received the wrong project");
          return {number:8,title:"Scoped review",url:"https://example.test/review/8",state:"open",baseRefName:"main",headRefName:head};
        },
      });
      server.registerVcsProvider({
        detect() { return null },
        openProject(cwd,projectRoot) {
          if (!["first","second"].includes(path.basename(projectRoot))) throw new Error("Choose a supported project inside the checkout");
          return {root:projectRoot,forge:"scoped-vcs"};
        },
        status(root) {return {branch:path.basename(root),dirty:false}},
        discard(fileRoot,paths) {
          if(path.basename(fileRoot)!=="first" || paths.some(item=>item!=="tracked.txt")) throw new Error("Wrong scoped file");
        },
      });
      return () => {};
    }
  `,
  );
  async function connect(restart = false) {
    const daemon = await createTestPaseoDaemon({
      paseoHomeRoot: home,
      cleanup: false,
      pluginsEnabled: true,
      ...(restart && {
        plugins: { "scoped-vcs": { source: "directory" as const, path: plugin, enabled: true } },
      }),
    });
    const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
    await client.connect();
    return { daemon, client };
  }
  let { daemon, client } = await connect();
  try {
    expect((await client.installDirectoryPlugin(plugin)).status).toBe("running");
    const selection = { providerId: "scoped-vcs", projectRoot: a };
    const options = await client.getProjectVcs();
    expect(options.providers).toEqual(
      expect.arrayContaining([
        { id: "git", label: "Git" },
        { id: "scoped-vcs", label: "Scoped VCS" },
      ]),
    );
    const first = await client.addProject(a, undefined, selection);
    expect(first.error).toBeNull();
    const id = first.project!.projectId;
    const second = await client.addProject(b);
    expect(second.error).toBeNull();
    expect((await client.getProjectVcs(second.project!.projectId)).selection).toBeNull();
    await client.setProjectVcs(second.project!.projectId, { ...selection, projectRoot: b });
    await expect(client.setProjectVcs(id, { ...selection, projectRoot: repo })).rejects.toThrow(
      "supported project",
    );
    await expect(client.setProjectVcs(id, { ...selection, projectRoot: b })).rejects.toThrow(
      "containing",
    );
    expect((await client.getProjectVcs(id)).selection).toEqual(selection);
    await client.close();
    await daemon.close();
    ({ daemon, client } = await connect(true));
    expect((await client.getProjectVcs(id)).selection).toEqual(selection);
    expect(await client.getCheckoutStatus(sub)).toMatchObject({
      vcs: { root: a, providerId: "scoped-vcs", forge: "scoped-vcs", status: { branch: "first" } },
    });
    expect(await client.getCheckoutStatus(b)).toMatchObject({
      vcs: { root: b, status: { branch: "second" } },
    });
    expect(await client.checkoutDiscardChanges(sub, { paths: ["tracked.txt"] })).toMatchObject({
      success: true,
    });
    expect(
      await client.checkoutDiscardChanges(sub, { paths: ["../second/tracked.txt"] }),
    ).toMatchObject({
      success: false,
      error: { message: expect.stringContaining("checkout-relative") },
    });
    expect(await client.checkoutPrStatus(sub)).toMatchObject({
      forge: "scoped-vcs",
      status: { title: "Scoped review" },
    });
    const existing = await client.createWorkspace({ source: { kind: "directory", path: b } });
    expect(existing.error).toBeNull();
    await client.archiveWorkspace(existing.workspace!.id, undefined, { deleteWorkingCopy: true });
    expect((await stat(b)).isDirectory()).toBe(true);
    await client.disablePlugin("scoped-vcs");
    expect((await client.getCheckoutStatus(sub)).error).toMatchObject({
      message: expect.stringContaining("scoped-vcs"),
    });
    await client.setProjectVcs(id, { providerId: "git", projectRoot: a });
    expect(await client.getCheckoutStatus(sub)).toMatchObject({ isGit: true });
    await client.setProjectVcs(id, null);
    expect((await client.getProjectVcs(id)).selection).toBeNull();
    expect((await client.getProjectVcs(second.project!.projectId)).selection).toMatchObject({
      projectRoot: b,
    });
  } finally {
    await client.close();
    await daemon.close();
    await rm(temp, { recursive: true, force: true });
  }
}, 60000);
