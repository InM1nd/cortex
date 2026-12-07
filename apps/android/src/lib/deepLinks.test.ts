import { describe, expect, it } from "vitest";
import { MAX_ATTACHMENT_BYTES } from "@cortex/core";
import { linkToHref, parseCortexLink, redirectSystemPathFor, shareToDraft } from "./deepLinks";

const NOTE = "44444444-4444-4444-8444-444444444444";

describe("deep links", () => {
  it("parses capture modes from widgets, the tile and launcher shortcuts", () => {
    expect(parseCortexLink("cortex://capture?mode=voice")).toEqual({ screen: "capture", mode: "voice" });
    expect(parseCortexLink("cortex://capture?mode=text")).toEqual({ screen: "capture", mode: "text" });
    expect(parseCortexLink("cortex:///capture?mode=voice")).toEqual({ screen: "capture", mode: "voice" });
    expect(parseCortexLink("/capture?mode=bogus")).toEqual({ screen: "capture", mode: null });
    expect(parseCortexLink("cortex://capture")).toEqual({ screen: "capture", mode: null });
    expect(parseCortexLink("cortex://?mode=voice")).toEqual({ screen: "capture", mode: "voice" });
    expect(parseCortexLink("cortex://capture?share=1")).toEqual({ screen: "share" });
  });

  it("opens a bare scheme on Inbox", () => {
    expect(parseCortexLink("cortex://")).toEqual({ screen: "inbox" });
    expect(redirectSystemPathFor("cortex://")).toBe("/inbox");
  });

  it("parses inbox and note links, rejecting malformed ids and foreign schemes", () => {
    expect(parseCortexLink("cortex://inbox")).toEqual({ screen: "inbox" });
    expect(parseCortexLink(`cortex://note/${NOTE.toUpperCase()}`)).toEqual({ screen: "note", id: NOTE });
    expect(parseCortexLink("cortex://note/../../etc")).toBeNull();
    expect(parseCortexLink("https://evil.example/inbox")).toBeNull();
    expect(parseCortexLink("cortex://nowhere")).toBeNull();
  });

  it("maps links to expo-router hrefs: capture and share to /capture, unknowns to /", () => {
    expect(redirectSystemPathFor("cortex://capture?mode=voice")).toBe("/capture?mode=voice");
    expect(redirectSystemPathFor("cortex://dataUrl=cortexShareKey#text")).toBe("/capture?share=1");
    expect(redirectSystemPathFor(`cortex://note/${NOTE}`)).toBe(`/note/${NOTE}`);
    expect(redirectSystemPathFor("cortex://nowhere")).toBe("/");
    expect(linkToHref({ screen: "inbox" })).toBe("/inbox");
    expect(redirectSystemPathFor("cortex://capture?mode=text")).toBe("/capture?mode=text");
    expect(redirectSystemPathFor("cortex://capture?share=1")).toBe("/capture?share=1");
    expect(redirectSystemPathFor("cortex://feed")).toBe("/feed");
    expect(parseCortexLink("cortex://projects")).toEqual({ screen: "projects" });
    expect(redirectSystemPathFor("cortex://projects")).toBe("/projects");
    expect(linkToHref({ screen: "capture", mode: null })).toBe("/capture");
  });
});

describe("share intent payloads", () => {
  it("combines shared title, text and URL without duplication", () => {
    expect(
      shareToDraft({ text: "Смотри https://x.dev/a", webUrl: "https://x.dev/a", meta: { title: "Статья" } }),
    ).toEqual({ text: "Статья\nСмотри https://x.dev/a", files: [], rejected: [] });
    expect(shareToDraft({ text: null, webUrl: "https://x.dev/b" }).text).toBe("https://x.dev/b");
  });

  it("turns shared images and PDFs into attachments and enforces the 25 MB limit", () => {
    const draft = shareToDraft({
      files: [
        { path: "file:///cache/IMG_1.jpg", fileName: "IMG_1.jpg", mimeType: "image/jpeg", size: 1200 },
        { path: "file:///cache/report.pdf", fileName: null, mimeType: "application/pdf", size: null },
        { path: "file:///cache/movie.mp4", fileName: "movie.mp4", mimeType: "video/mp4", size: MAX_ATTACHMENT_BYTES + 1 },
        { path: "file:///cache/blob", fileName: "", mimeType: "", size: MAX_ATTACHMENT_BYTES },
      ],
    });
    expect(draft.files).toEqual([
      { uri: "file:///cache/IMG_1.jpg", name: "IMG_1.jpg", mime: "image/jpeg", bytes: 1200 },
      { uri: "file:///cache/report.pdf", name: "report.pdf", mime: "application/pdf", bytes: 0 },
      { uri: "file:///cache/blob", name: "blob", mime: "application/octet-stream", bytes: MAX_ATTACHMENT_BYTES },
    ]);
    expect(draft.rejected).toEqual([{ name: "movie.mp4", reason: "larger than 25 MB" }]);
  });
});
