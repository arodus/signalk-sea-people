import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function extractReleaseNotes(changelog, tag) {
  if (
    !/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(tag ?? "")
  )
    throw new Error("Pass a version tag");
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((line) =>
    line.startsWith(`## ${tag.slice(1)} - `),
  );
  if (start < 0) throw new Error(`Missing changelog entry for ${tag}`);
  let end = start + 1;
  while (end < lines.length && !lines[end].startsWith("## ")) end++;
  const notes = lines
    .slice(start + 1, end)
    .join("\n")
    .trim();
  if (!notes) throw new Error(`Empty changelog entry for ${tag}`);
  return `${notes}\n`;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const notes = extractReleaseNotes(
    readFileSync("CHANGELOG.md", "utf8"),
    process.argv[2],
  );
  if (process.argv[3]) writeFileSync(process.argv[3], notes);
  else process.stdout.write(notes);
}
