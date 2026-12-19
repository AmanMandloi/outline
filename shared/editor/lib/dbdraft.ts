import type { Node } from "prosemirror-model";
import { isCode } from "./isCode";

/** The code block language that renders a DBDraft diagram. */
export const DBDRAFT_LANGUAGE = "dbdraft";

/** The DBDraft page that draws source passed in the URL fragment. */
export const DBDRAFT_EMBED_URL = "https://dbdraft.dev/embed/source";

/**
 * Returns true if the node is a code block holding DBDraft source.
 *
 * @param node the node to check.
 * @returns true if the node is a DBDraft code block.
 */
export function isDBDraft(node: Node) {
  return isCode(node) && node.attrs.language === DBDRAFT_LANGUAGE;
}

/**
 * Encodes bytes as base64url without padding.
 *
 * @param bytes the bytes to encode.
 * @returns the base64url string.
 */
function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/**
 * Compresses bytes with raw deflate.
 *
 * @param bytes the bytes to compress.
 * @returns the compressed bytes.
 */
async function deflateRaw(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const stream = new ReadableStream<BufferSource>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  }).pipeThrough(new CompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Builds the URL fragment that carries DBDraft source to the embed page. The
 * fragment is never sent to the server, so the source stays in the browser.
 * The language (DBML, DocML, SearchML, DWML or ArchML) is detected by DBDraft.
 *
 * @param source the diagram source.
 * @returns the fragment, without the leading "#".
 */
export async function encodeDBDraftFragment(source: string): Promise<string> {
  const bytes = new TextEncoder().encode(source);
  if (typeof CompressionStream !== "undefined") {
    try {
      return `s=auto&c=${toBase64Url(await deflateRaw(bytes))}`;
    } catch (_err) {
      // Fall through to the uncompressed encoding.
    }
  }
  return `s=auto&b=${toBase64Url(bytes)}`;
}

/**
 * Builds the address of the DBDraft embed page for the given source.
 *
 * @param source the diagram source.
 * @param isDark whether to render the diagram with the dark theme.
 * @returns the embed URL.
 */
export async function getDBDraftEmbedUrl(
  source: string,
  isDark: boolean
): Promise<string> {
  const fragment = await encodeDBDraftFragment(source);
  return `${DBDRAFT_EMBED_URL}?theme=${isDark ? "dark" : "light"}#${fragment}`;
}
