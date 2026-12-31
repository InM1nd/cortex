import { describe, expect, it } from "vitest";
import { findProposedProject, normalizeRepoKey, projectDisplayName, resolveRepoIdentity, slugify } from "./repoKey.ts";

describe("normalizeRepoKey", () => {
  it.each([
    ["git@github.com:Owner/Repo.git", "github.com/owner/repo"],
    ["https://github.com/Owner/Repo.git", "github.com/owner/repo"],
    ["https://github.com/Owner/Repo/", "github.com/owner/repo"],
    ["https://user:token@GitHub.com/Owner/Repo.git", "github.com/owner/repo"],
    ["ssh://git@github.com/Owner/Repo.git", "github.com/owner/repo"],
    ["ssh://git@github.com:2222/Owner/Repo.git", "github.com/owner/repo"],
    ["git+ssh://git@github.com/Owner/Repo", "github.com/owner/repo"],
    ["git://github.com/Owner/Repo.git", "github.com/owner/repo"],
    ["github.com:Owner/Repo", "github.com/owner/repo"],
    ["  git@gitlab.example.com:Group/Sub/Project.git  ", "gitlab.example.com/group/sub/project"],
    ["https://github.com/owner/my%20repo.git", "github.com/owner/my repo"],
  ])("%s -> %s", (input, expected) => {
    expect(normalizeRepoKey(input)).toBe(expected);
  });

  it.each(["", "   ", "/home/me/repo", "C:\\code\\repo", "https://github.com/", "https://github.com/onlyowner", "not a url"])(
    "returns null for %j",
    (input) => {
      expect(normalizeRepoKey(input)).toBeNull();
    },
  );

  it("gives SSH and HTTPS spellings the same key", () => {
    expect(normalizeRepoKey("git@github.com:a/b.git")).toBe(normalizeRepoKey("https://github.com/A/B"));
  });
});

describe("resolveRepoIdentity", () => {
  it("prefers upstream and lists both remotes as aliases", () => {
    expect(
      resolveRepoIdentity({
        upstreamUrl: "https://github.com/Upstream/Repo.git",
        originUrl: "git@github.com:me/Repo.git",
        dirname: "/home/me/code/repo",
      }),
    ).toEqual({ key: "github.com/upstream/repo", aliases: ["github.com/upstream/repo", "github.com/me/repo"] });
  });

  it("falls back to origin", () => {
    expect(resolveRepoIdentity({ originUrl: "git@github.com:me/Repo.git", dirname: "repo" })).toEqual({
      key: "github.com/me/repo",
      aliases: ["github.com/me/repo"],
    });
  });

  it("deduplicates identical remotes", () => {
    const identity = resolveRepoIdentity({
      upstreamUrl: "git@github.com:me/repo.git",
      originUrl: "https://github.com/me/repo",
      dirname: "x",
    });
    expect(identity.aliases).toEqual(["github.com/me/repo"]);
  });

  it("uses a local key from the directory name without leaking the absolute path", () => {
    expect(resolveRepoIdentity({ dirname: "/home/me/code/My Project/" })).toEqual({
      key: "local:my-project",
      aliases: [],
    });
    expect(resolveRepoIdentity({ upstreamUrl: "/srv/git/repo", originUrl: null, dirname: "C:\\work\\Repo" })).toEqual({
      key: "local:repo",
      aliases: [],
    });
  });
});

describe("slugify", () => {
  it.each([
    ["Hello, World!", "hello-world"],
    ["  --Already--Slugged--  ", "already-slugged"],
    ["Привет, мир", "privet-mir"],
    ["Щука и ёж", "shchuka-i-ezh"],
    ["Об'єкт їжі", "obyekt-yizhi"],
    ["Café déjà vu", "cafe-deja-vu"],
    ["Postgres 15 + pgvector", "postgres-15-pgvector"],
    ["Mixed English и Русский", "mixed-english-i-russkiy"],
  ])("%s -> %s", (input, expected) => {
    expect(slugify(input)).toBe(expected);
  });

  it("caps length at 80 without a trailing dash", () => {
    const slug = slugify(`${"word ".repeat(40)}`);
    expect(slug.length).toBeLessThanOrEqual(80);
    expect(slug.endsWith("-")).toBe(false);
    expect(slugify("a".repeat(200))).toHaveLength(80);
  });

  it("falls back when nothing slug-worthy remains", () => {
    expect(slugify("")).toBe("untitled");
    expect(slugify("!!! ???")).toBe("untitled");
    expect(slugify("日本語")).toBe("untitled");
  });
});

describe("projectDisplayName", () => {
  it.each([
    ["_shared", null, "Shared"],
    ["_shared", "Library", "Shared"],
    [null, null, "No project"],
    [null, "Anything", "No project"],
    ["github.com/inm1nd/jobber", "Jobber", "Jobber"],
    ["github.com/inm1nd/jobber", "  Jobber  ", "Jobber"],
    ["github.com/inm1nd/jobber", null, "jobber"],
    ["github.com/inm1nd/jobber", "", "jobber"],
    ["github.com/inm1nd/jobber", "   ", "jobber"],
    ["github.com/inm1nd/jobber", "github.com/inm1nd/jobber", "jobber"],
    ["github.com/inm1nd/jobber", "inm1nd/jobber", "jobber"],
    ["github.com/inm1nd/jobber/", undefined, "jobber"],
    ["notes", undefined, "notes"],
    ["notes", "notes", "notes"],
  ] as const)("%s + %s → %s", (key, title, expected) => {
    expect(projectDisplayName(key, title)).toBe(expected);
  });
});

describe("findProposedProject", () => {
  const project = (key: string, title = key, aliases: string[] = []) => ({ key, title, aliases });
  const murr = { key: "murr", title: "Мурр" };

  it.each([
    ["exact key", [project("murr"), project("github.com/a/murr")], "murr"],
    ["exact alias", [project("github.com/a/cat", "Cat", ["murr"]), project("github.com/a/murr")], "github.com/a/cat"],
    ["repo name", [project("github.com/inm1nd/Murr")], "github.com/inm1nd/Murr"],
    ["local repo name", [project("local:murr")], "local:murr"],
    ["alias repo name", [project("cat", "Cat", ["github.com/a/murr"])], "cat"],
    ["title ignoring case", [project("cat", " мурр ")], "cat"],
    ["ambiguous", [project("github.com/a/murr"), project("github.com/b/murr")], null],
    ["partial name", [project("github.com/a/murr-web", "Murr Web")], null],
    ["no projects", [], null],
  ])("%s", (_name, projects, expected) => {
    expect(findProposedProject(murr, projects)?.key ?? null).toBe(expected);
  });
});
