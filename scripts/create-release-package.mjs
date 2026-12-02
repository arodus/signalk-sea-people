import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function createReleasePackage(directory = process.cwd()) {
  const run = (command, args) =>
    execFileSync(command, args, { cwd: directory, encoding: "utf8" }).trim();
  const manifestPath = resolve(directory, "package.json");
  const original = readFileSync(manifestPath, "utf8");
  const manifest = JSON.parse(original);
  const gitHead = run("git", ["rev-parse", "HEAD"]);
  if (!/^[a-f0-9]{40}$/.test(gitHead))
    throw new Error("Invalid release commit");

  // npm pack does not reliably add gitHead. The Signal K registry needs it
  // to associate the published version with the plugin's CI results.
  let report;
  try {
    writeFileSync(manifestPath, JSON.stringify({ ...manifest, gitHead }));
    // The workflow builds first; preserve that output without running hooks again.
    const args = ["pack", "--json", "--ignore-scripts"];
    report = JSON.parse(
      process.env.npm_execpath
        ? run(process.execPath, [process.env.npm_execpath, ...args])
        : run("npm", args),
    )[0];
  } finally {
    writeFileSync(manifestPath, original);
  }
  const packageFile = report.filename;
  const packedManifest = JSON.parse(
    run("tar", ["-xOf", packageFile, "package/package.json"]),
  );
  if (packedManifest.gitHead !== gitHead)
    throw new Error("Release package is missing the tagged commit");

  const checksumFile = `${packageFile}.sha256`;
  const checksum = createHash("sha256")
    .update(readFileSync(resolve(directory, packageFile)))
    .digest("hex");
  writeFileSync(
    resolve(directory, checksumFile),
    `${checksum}  ${packageFile}\n`,
  );
  return { packageFile, checksumFile };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const { packageFile, checksumFile } = createReleasePackage();
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `package-file=${packageFile}\nchecksum-file=${checksumFile}\n`,
    );
  console.log(`Created ${packageFile} and ${checksumFile}`);
}
