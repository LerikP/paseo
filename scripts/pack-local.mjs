import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
const { devDependencies, scripts } = await readJson(join(root, "package.json"));
const { version, engines } = await readJson(join(root, "packages/cli/package.json"));
if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version)) throw new Error("Invalid CLI version");
const name = `Paseo-Local-CLI-${version}`;
const output = join(root, "artifacts", name);
const workspaces = ["cli", "client", "highlight", "plugin", "protocol", "relay", "server"];
const stage = await mkdtemp(join(tmpdir(), "paseo-local-"));
const bundle = join(stage, name);

try {
  // Use npm's package allowlists, not the contents of a developer checkout.
  // The build already ran; prepack would rebuild the server and web UI.
  execFileSync(
    "npm",
    [
      "pack",
      "--silent",
      "--ignore-scripts",
      "--pack-destination",
      stage,
      ...workspaces.map((pkg) => `--workspace=@getpaseo/${pkg}`),
    ],
    { cwd: root, stdio: "inherit" },
  );
  for (const pkg of workspaces) {
    const dir = join(bundle, "packages", pkg);
    await mkdir(dir, { recursive: true });
    execFileSync("tar", [
      "-xzf",
      join(stage, `getpaseo-${pkg}-${version}.tgz`),
      "-C",
      dir,
      "--strip-components=1",
    ]);
  }
  await access(join(bundle, "packages/server/dist/server/web-ui/index.html"));
  await copyFile(join(root, "LICENSE"), join(bundle, "LICENSE"));
  await mkdir(join(bundle, "scripts"));
  await copyFile(
    join(root, "scripts/postinstall-patches.mjs"),
    join(bundle, "scripts/postinstall-patches.mjs"),
  );
  // Resolve the SDK from the installed server workspace, including nested dependencies.
  await copyFile(
    join(root, "scripts/smoke-local.mjs"),
    join(bundle, "packages/server/smoke-local.mjs"),
  );
  await writeFile(
    join(bundle, "package.json"),
    JSON.stringify(
      {
        name: "paseo-local-bundle",
        version,
        private: true,
        license: "Apache-2.0",
        engines,
        workspaces: ["packages/*"],
        // The bundle installs with --omit=dev, but still needs to patch the server SDK.
        dependencies: { "patch-package": devDependencies["patch-package"] },
        scripts: {
          postinstall: scripts.postinstall,
          start: "paseo-local daemon run",
          cli: "paseo-local",
          test: "node --unhandled-rejections=strict --test packages/server/smoke-local.mjs",
        },
      },
      null,
      2,
    ) + "\n",
  );
  await writeFile(
    join(bundle, "README.md"),
    `# Paseo Local ${version}

Use Node.js ${engines.node} and npm. Run from this directory:

    npm ci --omit=dev --no-audit --no-fund
    npm test
    PASEO_WEB_UI_ENABLED=true npm start

Open http://127.0.0.1:6768/ locally. Stop with Ctrl+C. Run \`npm run cli -- --help\` for CLI usage.
`,
  );

  // Prune the source lockfile offline. Resolving from scratch can pull upstream packages.
  await copyFile(join(root, "package-lock.json"), join(bundle, "package-lock.json"));
  execFileSync(
    "npm",
    ["install", "--package-lock-only", "--ignore-scripts", "--offline", "--no-audit", "--no-fund"],
    { cwd: bundle, stdio: "inherit" },
  );
  const { packages } = await readJson(join(bundle, "package-lock.json"));
  // The postinstall hook runs patch-package from the server workspace for this SDK.
  const sdk = packages["packages/server/node_modules/@opencode-ai/sdk"];
  if (!sdk?.version) throw new Error("Expected the OpenCode SDK in the server workspace");
  const patch = `@opencode-ai+sdk+${sdk.version}.patch`;
  await mkdir(join(bundle, "patches"));
  await copyFile(join(root, "patches", patch), join(bundle, "patches", patch));
  for (const [path, dep] of Object.entries(packages)) {
    if (path.includes("node_modules/@getpaseo/") && !dep.link) {
      throw new Error(`Expected a local workspace for ${path}`);
    }
  }

  await mkdir(output, { recursive: true });
  const archive = `${name}.tar.gz`;
  execFileSync("tar", ["-czf", archive, "-C", stage, name], {
    cwd: output,
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  });
  const digest = createHash("sha256")
    .update(await readFile(join(output, archive)))
    .digest("hex");
  await writeFile(join(output, "SHA256SUMS"), `${digest}  ${archive}\n`);
  console.log(`Paseo Local bundle and SHA256SUMS: ${output}`);
} finally {
  await rm(stage, { recursive: true, force: true });
}
