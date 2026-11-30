import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const readJson = async (file) => JSON.parse(await readFile(path.join(root, file), "utf8"));
const sdkNames = ["@ui-sdk/core", "@ui-sdk/react"];
const workspaces = ["packages/cell-ui", "apps/cell-ui", "apps/docs"];

export async function verifyUiSdkVersions() {
  const [manifests, lock, registry] = await Promise.all([
    Promise.all(workspaces.map((workspace) => readJson(`${workspace}/package.json`))),
    readJson("package-lock.json"),
    readJson("registry.json"),
  ]);
  const version = manifests[0].dependencies?.[sdkNames[0]];
  if (!/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u.test(version ?? "")) {
    throw new Error("Cell UI must pin @ui-sdk/core to an exact release.");
  }
  for (const [index, workspace] of workspaces.entries()) {
    for (const name of sdkNames) {
      if (manifests[index].dependencies?.[name] !== version || lock.packages[workspace]?.dependencies?.[name] !== version) {
        throw new Error(`${workspace} manifest and lock must pin ${name} to ${version}.`);
      }
    }
  }
  for (const name of sdkNames) {
    const location = `node_modules/${name}`;
    const basename = name.split("/")[1];
    const tarball = `https://registry.npmjs.org/${name}/-/${basename}-${version}.tgz`;
    const entries = Object.entries(lock.packages).filter(([key]) => key === location || key.endsWith(`/${location}`));
    if (!entries.length || entries.some(([, entry]) =>
      entry.version !== version || entry.resolved !== tarball || !entry.integrity)) {
      throw new Error(`Package lock must resolve every ${name} to published release ${version}.`);
    }
    for (const workspace of workspaces) {
      const locations = [`${workspace}/${location}`, `${path.posix.dirname(workspace)}/${location}`, location];
      if (!locations.some((key) => Object.hasOwn(lock.packages, key))) {
        throw new Error(`Package lock must resolve ${name} from ${workspace}.`);
      }
    }
  }
  const item = registry.items.find(({ name }) => name === "cell-ui");
  const pins = item?.dependencies.filter((entry) => sdkNames.some((name) => entry === name || entry.startsWith(`${name}@`))) ?? [];
  if (pins.length !== sdkNames.length || !sdkNames.every((name) => pins.includes(`${name}@${version}`))) {
    throw new Error(`The Cell UI Registry item must pin both UI SDK packages to ${version}. Run npm run cell-ui:registry:generate.`);
  }
  console.log(`Verified Cell UI UI SDK pins at ${version}.`);
}

if (import.meta.main) await verifyUiSdkVersions();
