import { describe, expect, it } from "vitest";
import { NO_PROJECT, buildGraphData, isBoilerplateReason, linkReason, matchesGraphFilter, projectByRef, resolveHomeProject, resolveHomes, typeColor, type GraphFilter, type GraphLinkInput, type GraphNoteInput } from "./graph.ts";

const notes: GraphNoteInput[] = [
  { id: "a", title: "A", type: "solution", project_key: "p1", status: "active" },
  { id: "b", title: "B", type: "pattern", project_key: "p1", status: "active" },
  { id: "c", title: "C", type: "idea", project_key: "p2", status: "active" },
  { id: "d", title: "D", type: "solution", project_key: null, status: "archived" },
];
const links: GraphLinkInput[] = [
  { from_id: "a", to_id: "b", kind: "relates" },
  { from_id: "a", to_id: "b", kind: "relates" },
  { from_id: "a", to_id: "b", kind: "implements" },
  { from_id: "b", to_id: "c", kind: "derived_from" },
  { from_id: "c", to_id: "d", kind: "supersedes" },
  { from_id: "a", to_id: "gone", kind: "relates" },
];
const all: GraphFilter = { project: null, types: [], includeArchived: false };

describe("buildGraphData", () => {
  it("builds nodes with their degree, deduplicating edges", () => {
    const data = buildGraphData(notes, links, all);
    expect(data.nodes.map((n) => n.id)).toEqual(["a", "b", "c"]);
    expect(data.links.map((l) => `${l.source}>${l.target}:${l.kind}`)).toEqual(["a>b:relates", "a>b:implements", "b>c:derived_from"]);
    const b = data.nodes.find((n) => n.id === "b");
    expect(b).toMatchObject({ degree: 3, homeProject: "p1", isShared: false });
  });

  it("counts links to unknown notes as dangling and drops them", () => {
    expect(buildGraphData(notes, links, all).dangling).toBe(1);
  });

  it("drops edges to filtered-out notes without calling them dangling", () => {
    const data = buildGraphData(notes, links, { ...all, project: "p1" });
    expect(data.nodes.map((n) => n.id)).toEqual(["a", "b"]);
    expect(data.links).toHaveLength(2);
    expect(data.dangling).toBe(1);
  });

  it("filters by type and archived status, and supports the no-project bucket", () => {
    expect(buildGraphData(notes, links, { ...all, types: ["solution"] }).nodes.map((n) => n.id)).toEqual(["a"]);
    expect(buildGraphData(notes, links, { ...all, includeArchived: true, types: ["solution"] }).nodes.map((n) => n.id)).toEqual(["a", "d"]);
    expect(buildGraphData(notes, links, { ...all, includeArchived: true, project: NO_PROJECT }).nodes.map((n) => n.id)).toEqual(["d"]);
  });

  it("filters by recency and hides orphans", () => {
    const dated = notes.map((n, i) => ({ ...n, updated_at: `2026-12-0${i + 1}T00:00:00Z` }));
    expect(buildGraphData(dated, links, { ...all, since: "2026-12-02T00:00:00Z" }).nodes.map((n) => n.id)).toEqual(["b", "c"]);
    const lonely = [...notes, { id: "e", title: "E", type: "idea" as const, project_key: null, status: "active" as const }];
    expect(buildGraphData(lonely, links, { ...all, hideOrphans: true }).nodes.map((n) => n.id)).toEqual(["a", "b", "c"]);
  });
});

describe("home projects", () => {
  const projects = [
    { key: "_shared", aliases: ["github.com/me/odd"] },
    { key: "github.com/me/ski", aliases: ["github.com/old/ski", "ski"] },
    { key: "github.com/me/app", aliases: [] },
  ];
  const shared = (origin_repo?: string | null) => ({ project_key: "_shared", ...(origin_repo === undefined ? {} : { origin_repo }) });

  it("finds a project by key first, then by alias, never _shared", () => {
    expect(projectByRef("github.com/old/ski", projects)?.key).toBe("github.com/me/ski");
    expect(projectByRef("app", [{ key: "x", aliases: ["app"] }, { key: "app", aliases: [] }])?.key).toBe("app");
    expect(projectByRef("github.com/me/odd", projects)).toBeUndefined();
    expect(projectByRef("_shared", projects)).toBeUndefined();
    expect(projectByRef(null, projects)).toBeUndefined();
  });

  it("sends a Shared note home by key, alias, then its project card", () => {
    expect(resolveHomeProject(shared("github.com/me/ski"), projects)).toEqual({ homeProject: "github.com/me/ski", isShared: true });
    expect(resolveHomeProject(shared("ski"), projects)).toEqual({ homeProject: "github.com/me/ski", isShared: true });
    expect(resolveHomeProject(shared(), projects, "github.com/me/app")).toEqual({ homeProject: "github.com/me/app", isShared: true });
    expect(resolveHomeProject(shared("ski"), projects, "github.com/me/app").homeProject).toBe("github.com/me/ski");
    expect(resolveHomeProject(shared("marswalk"), projects)).toEqual({ homeProject: "_shared", isShared: true });
    expect(resolveHomeProject(shared(null), projects)).toEqual({ homeProject: "_shared", isShared: true });
  });

  it("keeps other notes in their own project, whatever repo they came from", () => {
    expect(resolveHomeProject({ project_key: "github.com/me/app", origin_repo: "ski" }, projects)).toEqual({ homeProject: "github.com/me/app", isShared: false });
    expect(resolveHomeProject({ project_key: "unknown" }, projects)).toEqual({ homeProject: "unknown", isShared: false });
    expect(resolveHomeProject({ project_key: null, origin_repo: "ski" }, projects)).toEqual({ homeProject: null, isShared: false });
  });

  it("filters a project together with its Shared notes, and _shared across all homes", () => {
    const list: GraphNoteInput[] = [
      { id: "card", title: "App", type: "project", project_key: "github.com/me/app", status: "active" },
      { id: "own", title: "Own", type: "rule", project_key: "github.com/me/app", status: "active" },
      { id: "byRepo", title: "By repo", type: "pattern", project_key: "_shared", status: "active", origin_repo: "ski" },
      { id: "byCard", title: "By card", type: "pattern", project_key: "_shared", status: "active" },
      { id: "lost", title: "Lost", type: "pattern", project_key: "_shared", status: "active", origin_repo: "marswalk" },
    ];
    const toCard: GraphLinkInput[] = [{ from_id: "byCard", to_id: "card", kind: "derived_from", reason: "Harvested from this project" }];
    const homes = resolveHomes(list, toCard, projects);
    const ids = (project: string, from = homes) => buildGraphData(list, toCard, { ...all, project }, from).nodes.map((n) => n.id);
    expect(ids("github.com/me/app")).toEqual(["card", "own", "byCard"]);
    expect(ids("github.com/me/ski")).toEqual(["byRepo"]);
    expect(ids("_shared")).toEqual(["byRepo", "byCard", "lost"]);

    const apart = resolveHomes(list, toCard, projects, false);
    expect(ids("github.com/me/app", apart)).toEqual(["card", "own"]);
    expect(ids("_shared", apart)).toEqual(["byRepo", "byCard", "lost"]);
    expect(matchesGraphFilter(list[2]!, { ...all, project: "_shared" })).toBe(true);
  });
});

describe("link reasons", () => {
  it("recognises boilerplate and keeps real reasons", () => {
    for (const text of [null, undefined, "", "  ", "wikilink", "Harvested from this project", "Reusable artifact from completed task", "Backlog note for the release"]) {
      expect(isBoilerplateReason(text)).toBe(true);
      expect(linkReason(text)).toBeNull();
    }
    expect(linkReason(" Same retry policy ")).toBe("Same retry policy");
    expect(isBoilerplateReason("Replaces the wikilink parser")).toBe(false);
  });

  it("reaches the edges cleaned", () => {
    const data = buildGraphData(notes, [
      { from_id: "a", to_id: "b", kind: "relates", reason: "wikilink", created_by: "user", confirmed: true },
      { from_id: "b", to_id: "c", kind: "relates", reason: "Shares the cache" },
    ], all);
    expect(data.links).toEqual([
      { source: "a", target: "b", kind: "relates", reason: null, created_by: "user", confirmed: true },
      { source: "b", target: "c", kind: "relates", reason: "Shares the cache" },
    ]);
  });
});

describe("typeColor", () => {
  it("gives project cards a dark color on the light theme", () => {
    expect(typeColor("project", "light")).not.toBe(typeColor("project", "dark"));
  });
});
