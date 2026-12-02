import assert from "node:assert/strict";
import test from "node:test";
import { extractReleaseNotes } from "../scripts/release-notes.mjs";

test("release notes include only the selected version's user-facing changes", () => {
  const changelog =
    "# Changelog\r\n\r\n## Unreleased\r\n\r\n- Future work\r\n\r\n## 0.1.0 - 2026-12-02\r\n\r\n### Added\r\n\r\n- Passage tracking\r\n\r\n## 0.0.1 - 2026-12-01\r\n\r\n- Older work\r\n";
  assert.equal(
    extractReleaseNotes(changelog, "v0.1.0"),
    "### Added\n\n- Passage tracking\n",
  );
  assert.equal(
    extractReleaseNotes(
      "## 0.1.0-beta.1 - 2026-12-02\n\n- Preview\n",
      "v0.1.0-beta.1",
    ),
    "- Preview\n",
  );
});

test("release notes fail closed for absent, empty, or invalid version entries", () => {
  assert.throws(
    () =>
      extractReleaseNotes("## 0.1.01 - 2026-12-02\n- Other version", "v0.1.0"),
    /Missing changelog/,
  );
  assert.throws(
    () =>
      extractReleaseNotes(
        "## 0.1.0 - 2026-12-02\n\n## 0.0.1 - 2026-12-01\n- Older work",
        "v0.1.0",
      ),
    /Empty changelog/,
  );
  assert.throws(() => extractReleaseNotes("", "main"), /version tag/);
});
