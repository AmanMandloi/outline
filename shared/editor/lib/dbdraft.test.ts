import { inflateRawSync } from "node:zlib";
import { Schema } from "prosemirror-model";
import {
  DBDRAFT_EMBED_URL,
  encodeDBDraftFragment,
  getDBDraftEmbedUrl,
  isDBDraft,
} from "./dbdraft";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { group: "block", content: "text*" },
    code_fence: {
      group: "block",
      content: "text*",
      attrs: { language: { default: "none" } },
    },
    text: {},
  },
});

/** Decodes a fragment built by encodeDBDraftFragment. */
function decode(fragment: string) {
  const params = new URLSearchParams(fragment);
  const compressed = params.get("c");
  if (compressed !== null) {
    return inflateRawSync(Buffer.from(compressed, "base64url")).toString(
      "utf8"
    );
  }
  return Buffer.from(params.get("b") ?? "", "base64url").toString("utf8");
}

describe("isDBDraft", () => {
  it("should match code blocks with the dbdraft language", () => {
    const text = schema.text("Table users {}");
    expect(
      isDBDraft(schema.nodes.code_fence.create({ language: "dbdraft" }, text))
    ).toBe(true);
    expect(
      isDBDraft(schema.nodes.code_fence.create({ language: "mermaid" }, text))
    ).toBe(false);
    expect(isDBDraft(schema.nodes.paragraph.create(null, text))).toBe(false);
  });
});

describe("encodeDBDraftFragment", () => {
  it("should round-trip source and ask DBDraft to detect the language", async () => {
    const source =
      'Table users {\n  id int [pk]\n  name varchar [note: "Ünïcödé ✓"]\n}\n';
    const fragment = await encodeDBDraftFragment(source);

    expect(fragment).toMatch(/^s=auto&[cb]=[A-Za-z0-9_-]+$/);
    expect(decode(fragment)).toBe(source);
  });

  it("should compress large source", async () => {
    const source = "Table t {\n  id int\n}\n".repeat(500);
    const fragment = await encodeDBDraftFragment(source);

    expect(fragment.startsWith("s=auto&c=")).toBe(true);
    expect(fragment.length).toBeLessThan(source.length / 10);
    expect(decode(fragment)).toBe(source);
  });
});

describe("getDBDraftEmbedUrl", () => {
  it("should keep the source in the fragment and the theme in the query", async () => {
    const url = new URL(await getDBDraftEmbedUrl("Table a {}", true));

    expect(`${url.origin}${url.pathname}`).toBe(DBDRAFT_EMBED_URL);
    expect(url.searchParams.get("theme")).toBe("dark");
    expect(url.search).not.toContain("Table");
    expect(decode(url.hash.slice(1))).toBe("Table a {}");
  });

  it("should use the light theme", async () => {
    const url = new URL(await getDBDraftEmbedUrl("Table a {}", false));
    expect(url.searchParams.get("theme")).toBe("light");
  });
});
