import assert from "node:assert/strict";
import test from "node:test";
import { verifyReleaseCi } from "../scripts/verify-release-ci.mjs";

const repository = "example/plugin";
const sha = "a".repeat(40);
const success = {
  id: 1,
  head_sha: sha,
  head_branch: "main",
  event: "push",
  repository: { full_name: repository },
  path: ".github/workflows/signalk-ci.yml",
  status: "completed",
  conclusion: "success",
  html_url: "https://github.com/example/plugin/actions/runs/1",
};

const successRuns = ["ci.yml", "signalk-ci.yml"].map((workflow) => ({
  ...success,
  path: `.github/workflows/${workflow}`,
}));

test("release gate requires both CI workflows", () => {
  for (const run of successRuns) {
    assert.throws(
      () => verifyReleaseCi(repository, sha, () => [run]),
      /No main CI run/,
    );
  }
  assert.match(
    verifyReleaseCi(repository, sha, () => successRuns),
    /Verified successful main CI/,
  );
});

test("release CI accepts only a successful main run for the exact tagged commit", () => {
  assert.match(
    verifyReleaseCi(repository, sha, () => successRuns),
    /Verified successful main CI/,
  );
  for (const mismatch of [
    { head_sha: "b".repeat(40) },
    { head_branch: "feature/change" },
    { event: "pull_request" },
    { repository: { full_name: "another/plugin" } },
    { path: ".github/workflows/unrelated.yml" },
  ]) {
    assert.throws(
      () =>
        verifyReleaseCi(repository, sha, () =>
          successRuns.map((run) => ({ ...run, ...mismatch })),
        ),
      /No main CI run/,
    );
  }
  assert.throws(
    () => verifyReleaseCi(repository, sha, () => []),
    /No main CI run/,
  );
});

test("a newer pending, failed, cancelled or skipped CI run blocks an older pass", () => {
  for (const state of [
    { status: "queued", conclusion: null },
    { status: "in_progress", conclusion: null },
    { status: "completed", conclusion: "failure" },
    { status: "completed", conclusion: "cancelled" },
    { status: "completed", conclusion: "skipped" },
  ]) {
    assert.throws(
      () =>
        verifyReleaseCi(repository, sha, () => [
          ...successRuns,
          { ...successRuns[0], id: 2, ...state },
        ]),
      /Latest main CI/,
    );
  }
  assert.match(
    verifyReleaseCi(repository, sha, () => [
      ...successRuns.map((run) => ({ ...run, id: 2 })),
      { ...successRuns[0], conclusion: "failure" },
    ]),
    /Verified successful main CI/,
  );
});

test("release CI rejects invalid inputs before querying GitHub and propagates API errors", () => {
  const noQuery = () => {
    throw new Error("Unexpected query");
  };
  assert.throws(
    () => verifyReleaseCi("invalid", sha, noQuery),
    /GITHUB_REPOSITORY/,
  );
  assert.throws(
    () => verifyReleaseCi(repository, "v0.1.0", noQuery),
    /full tagged commit SHA/,
  );
  assert.throws(
    () =>
      verifyReleaseCi(repository, sha, () => {
        throw new Error("API unavailable");
      }),
    /API unavailable/,
  );
});
