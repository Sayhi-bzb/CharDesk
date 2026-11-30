import { setTimeout } from "node:timers/promises";
import { releasedPackages } from "./workspace-packages.mjs";

const [version] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version ?? "")) {
  throw new Error("Usage: node scripts/release/check-npm-publication.mjs <release-version>");
}

async function fetchManifest(spec, url) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      if (response.status !== 429 && response.status < 500) return response;
      await response.body?.cancel();
      throw new Error(`HTTP ${response.status}`);
    } catch (cause) {
      if (attempt === 3) throw new Error(`Cannot verify public npm status for ${spec}`, { cause });
      console.error(`${spec}: npm lookup attempt ${attempt} failed: ${cause.message}`);
      await setTimeout(attempt * 1_000);
    }
  }
}

const published = await Promise.all(releasedPackages.map(async ({ name }) => {
  const spec = `${name}@${version}`;
  const url = `https://registry.npmjs.org/${encodeURIComponent(name)}/${version}`;
  const response = await fetchManifest(spec, url);
  if (response.status === 404) {
    await response.body?.cancel();
    console.error(`${spec}: absent from public npm`);
    return null;
  }
  if (!response.ok) {
    throw new Error(`Cannot verify public npm status for ${spec}: HTTP ${response.status}`);
  }
  const manifest = await response.json();
  if (manifest.name !== name || manifest.version !== version) {
    throw new Error(`Public npm returned unexpected package metadata for ${spec}`);
  }
  console.error(`${spec}: present on public npm`);
  return name;
}));

console.log(`published=${JSON.stringify(published.filter(Boolean))}`);
