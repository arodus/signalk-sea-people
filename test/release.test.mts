import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createReleasePackage } from "../scripts/create-release-package.mjs";
import { verifyPublishedRelease } from "../scripts/verify-published-release.mjs";

test("release tarball identifies its commit and checksum without changing the source manifest", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "sea-people-release-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const manifest = JSON.stringify({
    name: "sea-people-release-fixture",
    version: "0.0.0-test.1",
    files: ["plugin.mjs"],
    scripts: { prepack: "exit 1" },
  });
  writeFileSync(join(directory, "package.json"), manifest);
  writeFileSync(join(directory, "plugin.mjs"), "export default () => {};\n");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: directory, encoding: "utf8" }).trim();
  git("init", "--quiet");
  git("add", "package.json", "plugin.mjs");
  git(
    "-c",
    "commit.gpgsign=false",
    "-c",
    "core.hooksPath=disabled-hooks",
    "-c",
    "user.name=Release Test",
    "-c",
    "user.email=release@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "test: package fixture",
  );

  const { packageFile, checksumFile } = createReleasePackage(directory);
  const archive = readFileSync(join(directory, packageFile));
  const packedManifest = JSON.parse(
    execFileSync("tar", ["-xOf", packageFile, "package/package.json"], {
      // GNU tar treats a Windows drive letter in an archive path as a host.
      cwd: directory,
      encoding: "utf8",
    }),
  );
  assert.equal(packedManifest.gitHead, git("rev-parse", "HEAD"));
  assert.equal(packedManifest.version, "0.0.0-test.1");
  assert.equal(readFileSync(join(directory, "package.json"), "utf8"), manifest);
  assert.equal(
    readFileSync(join(directory, checksumFile), "utf8"),
    `${createHash("sha256").update(archive).digest("hex")}  ${packageFile}\n`,
  );
});

test("failed packing restores the original manifest", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "sea-people-release-failure-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  // Give git a real HEAD, then make npm fail after gitHead is injected.
  execFileSync("git", ["init", "--quiet", directory]);
  execFileSync("git", [
    "-C",
    directory,
    "-c",
    "commit.gpgsign=false",
    "-c",
    "core.hooksPath=disabled-hooks",
    "-c",
    "user.name=Release Test",
    "-c",
    "user.email=release@example.invalid",
    "commit",
    "--allow-empty",
    "--quiet",
    "-m",
    "test: empty fixture",
  ]);
  const manifest = JSON.stringify({
    name: "release-fixture",
    version: "0.0.0",
  });
  writeFileSync(join(directory, "package.json"), manifest);
  // A file cannot be used as the output directory on any supported platform.
  writeFileSync(join(directory, ".npmrc"), "pack-destination=package.json\n");
  assert.throws(
    () => createReleasePackage(directory),
    process.platform === "win32" ? /ENOENT/ : /ENOTDIR/,
  );
  assert.equal(readFileSync(join(directory, "package.json"), "utf8"), manifest);
});

const expected = {
  name: "sea-people-release-fixture",
  version: "0.1.0",
  gitHead: "a".repeat(40),
  integrity: "sha512-fixture",
};
const published = {
  name: expected.name,
  version: expected.version,
  gitHead: expected.gitHead,
  dist: { integrity: expected.integrity },
};

test("publication verification waits for registry propagation", async () => {
  let calls = 0;
  const waits: number[] = [];
  await verifyPublishedRelease(expected, {
    attempts: 3,
    read: (spec: string) => {
      assert.equal(spec, `${expected.name}@${expected.version}`);
      calls++;
      if (calls === 1) throw new Error("E404");
      if (calls === 2) return { ...published, gitHead: undefined };
      return published;
    },
    wait: async (delay: number) => {
      waits.push(delay);
    },
  });
  assert.equal(calls, 3);
  assert.deepEqual(waits, [10_000, 10_000]);
});

for (const [description, metadata] of [
  ["wrong package", { ...published, name: "another-package" }],
  ["wrong version", { ...published, version: "0.0.1" }],
  ["wrong commit", { ...published, gitHead: "b".repeat(40) }],
  ["missing commit", { ...published, gitHead: undefined }],
  [
    "different tarball",
    { ...published, dist: { integrity: "sha512-different" } },
  ],
  ["missing integrity", { ...published, dist: undefined }],
] as const) {
  test(`publication verification rejects ${description}`, async () => {
    await assert.rejects(
      verifyPublishedRelease(expected, { attempts: 1, read: () => metadata }),
      /Unable to verify/,
    );
  });
}

test("registry errors exhaust bounded retries without accepting a release", async () => {
  let calls = 0;
  await assert.rejects(
    verifyPublishedRelease(expected, {
      attempts: 2,
      read: () => {
        calls++;
        throw new Error("registry unavailable");
      },
      wait: async () => {},
    }),
    /Unable to verify/,
  );
  assert.equal(calls, 2);
});
