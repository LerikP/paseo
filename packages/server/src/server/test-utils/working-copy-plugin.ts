import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";

export async function createWorkingCopyTestPlugin() {
  const temp = await realpath(await mkdtemp(path.join(tmpdir(), "paseo-working-copy-")));
  const plugin = path.join(temp, "plugin");
  const source = path.join(temp, "source");
  const project = path.join(source, "project");
  await mkdir(plugin);
  await mkdir(project, { recursive: true });
  await writeFile(
    path.join(plugin, "paseo-plugin.json"),
    JSON.stringify({
      id: "working-copy-test",
      requirements: { paseo: ">=0.20.3" },
    }),
  );
  await writeFile(
    path.join(plugin, "index.server.ts"),
    `
    import path from "node:path";
    import { existsSync, mkdirSync, rmSync, unlinkSync } from "node:fs";
    export default function contribute(server) {
      const source = ${JSON.stringify(source)};
      const copies = new Map();
      server.registerVcsProvider({
        detect(cwd) {
          for (const root of [source, ...copies.keys()]) {
            if ((cwd === root || cwd.startsWith(root + path.sep)) &&
              !existsSync(path.join(root, "offline"))) return { root };
          }
          return null;
        },
        workingCopyState(root, target) {
          if (root !== source) throw new Error("Wrong source checkout");
          if (!copies.has(target)) return "missing";
          return existsSync(path.join(target, "offline")) ? "disconnected" : "connected";
        },
        createWorkingCopy(root, {path: target, branch, baseRef}) {
          if (root !== source || !branch || baseRef !== "main") throw new Error("Wrong creation request");
          mkdirSync(path.join(target, "project"), { recursive: true });
          copies.set(target, branch);
          throw new Error("Reply lost after create");
        },
        deleteWorkingCopy(root, target) {
          if (existsSync(path.join(target, "project", "edit"))) throw new Error("Protected local edit");
          rmSync(target, { recursive: true });
          copies.delete(target);
        },
        reconnectWorkingCopy(root, target) {
          if (!copies.has(target)) throw new Error("Cannot reconnect a deleted copy");
          unlinkSync(path.join(target, "offline"));
        },
        status(root) { return { branch: copies.get(root) ?? "main", baseRef: "main", dirty: existsSync(path.join(root, "project", "edit")) }; },
      });
      return () => {};
    }
  `,
  );
  return { plugin, source, project, cleanup: () => rm(temp, { recursive: true, force: true }) };
}
