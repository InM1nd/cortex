import assert from "node:assert/strict";
import { test } from "node:test";
import { parseReleaseTag } from "./set-release-version.mjs";

test("maps tags to strictly increasing versionCodes", () => {
  assert.deepEqual(parseReleaseTag("v0.1.0"), { version: "0.1.0", versionCode: 1000 });
  assert.deepEqual(parseReleaseTag("v1.2.3"), { version: "1.2.3", versionCode: 1002003 });
  assert.ok(parseReleaseTag("v0.10.0").versionCode > parseReleaseTag("v0.9.999").versionCode);
});

test("rejects anything that is not a plain release tag", () => {
  for (const tag of ["", "latest", "v1.2", "v1.2.3-beta", "v1.2.3; rm -rf /", "1.2.3.4", undefined]) {
    assert.throws(() => parseReleaseTag(tag), /expected a tag/, String(tag));
  }
});
