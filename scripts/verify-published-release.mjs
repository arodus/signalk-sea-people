import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";

function readPublishedPackage(spec) {
  const args = ["view", spec, "--json", "--prefer-online"];
  return JSON.parse(
    execFileSync(
      process.env.npm_execpath ? process.execPath : "npm",
      process.env.npm_execpath ? [process.env.npm_execpath, ...args] : args,
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ),
  );
}

export async function verifyPublishedRelease(
  expected,
  { read = readPublishedPackage, wait = setTimeout, attempts = 30 } = {},
) {
  const spec = `${expected.name}@${expected.version}`;
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const published = read(spec);
      if (
        published.name !== expected.name ||
        published.version !== expected.version ||
        published.gitHead !== expected.gitHead ||
        published.dist?.integrity !== expected.integrity
      )
        throw new Error(
          "Published package does not match the release artifact",
        );
      return;
    } catch (error) {
      lastError = error;
    }
    if (attempt < attempts) {
      console.log(
        `Waiting for npm registry propagation (${attempt}/${attempts})`,
      );
      await wait(10_000);
    }
  }
  throw new Error(`Unable to verify ${spec}`, { cause: lastError });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const manifest = JSON.parse(readFileSync("package.json", "utf8"));
  const gitHead = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  const integrity = `sha512-${createHash("sha512")
    .update(readFileSync(process.argv[2]))
    .digest("base64")}`;
  await verifyPublishedRelease({ ...manifest, gitHead, integrity });
  console.log(
    `${manifest.name}@${manifest.version} matches the release artifact`,
  );
}
