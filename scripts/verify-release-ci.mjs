import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const requiredWorkflows = ["ci.yml", "signalk-ci.yml"];

function listRuns(repository, workflow) {
  return JSON.parse(
    execFileSync(
      "gh",
      [
        "api",
        `repos/${repository}/actions/workflows/${workflow}/runs`,
        "--paginate",
        "--slurp",
      ],
      { encoding: "utf8" },
    ),
  ).flatMap((page) => page.workflow_runs);
}

export function verifyReleaseCi(repository, sha, getRuns = listRuns) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository ?? ""))
    throw new Error("GITHUB_REPOSITORY must identify the release repository");
  if (!/^[a-f0-9]{40}$/.test(sha ?? ""))
    throw new Error("Pass the full tagged commit SHA");

  return requiredWorkflows
    .map((workflow) => {
      // Never filter by success: a newer pending or failed run supersedes a pass.
      const runs = getRuns(repository, workflow, sha)
        .filter(
          (run) =>
            run.head_sha === sha &&
            run.head_branch === "main" &&
            run.event === "push" &&
            run.repository?.full_name === repository &&
            run.path === `.github/workflows/${workflow}`,
        )
        .sort((a, b) => b.id - a.id);
      const latest = runs[0];
      if (!latest)
        throw new Error(
          `${workflow}: No main CI run exists for ${sha}. Run main CI first.`,
        );
      if (latest.status !== "completed" || latest.conclusion !== "success")
        throw new Error(
          `${workflow}: Latest main CI for ${sha} is ${latest.status}/${latest.conclusion ?? "pending"}. ` +
            `Wait for successful main CI, then retry. ${latest.html_url}`,
        );
      return `${workflow}: Verified successful main CI for ${sha}: ${latest.html_url}`;
    })
    .join("\n");
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  console.log(verifyReleaseCi(process.env.GITHUB_REPOSITORY, process.argv[2]));
