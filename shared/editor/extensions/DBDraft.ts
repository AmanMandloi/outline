import { t } from "i18next";
import type { Node } from "prosemirror-model";
import type { EditorState, Transaction } from "prosemirror-state";
import { Plugin, PluginKey } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";
import { v4 as uuidv4 } from "uuid";
import type { Editor } from "../../../app/editor";
import { getDBDraftEmbedUrl, isDBDraft } from "../lib/dbdraft";
import { findBlockNodes } from "../queries/findChildren";
import { EditorStyleHelper } from "../styles/EditorStyleHelper";

export const pluginKey = new PluginKey<DecorationSet>("dbdraft");

/** Delay before an edit is sent to the preview, so typing does not redraw it on every key. */
const UPDATE_DELAY = 300;

/**
 * Permissions of the preview frame. Scripts are needed to draw the diagram,
 * same-origin keeps the DBDraft page working (it is never Outline's origin),
 * and popups let "Open in DBDraft" open a new tab.
 */
const SANDBOX =
  "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox";

/**
 * An interactive preview of one DBDraft block: a sandboxed frame of the
 * DBDraft embed page, which reads the source from the URL fragment. Later
 * edits only change the fragment, so the frame updates without reloading.
 */
export class DBDraftPreview {
  readonly id = uuidv4();
  readonly element: HTMLElement;

  constructor() {
    this.element = document.createElement("div");
    this.element.classList.add(EditorStyleHelper.dbdraftDiagram);
    this.element.contentEditable = "false";
  }

  /**
   * Shows the given source, after a short delay if a diagram is already shown.
   *
   * @param source the diagram source.
   * @param isDark whether to use the dark theme.
   */
  update(source: string, isDark: boolean) {
    if (source === this.source && isDark === this.isDark) {
      return;
    }

    const isFirst = this.source === undefined;
    this.source = source;
    this.isDark = isDark;
    clearTimeout(this.timeout);

    if (isFirst) {
      void this.render();
      return;
    }
    this.timeout = setTimeout(() => void this.render(), UPDATE_DELAY);
  }

  /**
   * Shows the current source with the given theme.
   *
   * @param isDark whether to use the dark theme.
   */
  setTheme(isDark: boolean) {
    if (this.source !== undefined) {
      this.update(this.source, isDark);
    }
  }

  private async render() {
    const source = this.source ?? "";
    const isDark = !!this.isDark;
    const request = ++this.request;

    if (source.trim().length === 0) {
      this.frame = undefined;
      this.element.classList.add("empty");
      this.element.innerText = t("Empty diagram");
      return;
    }

    const url = await getDBDraftEmbedUrl(source, isDark);

    // A newer render replaced this one while the source was being encoded.
    if (request !== this.request) {
      return;
    }

    if (!this.frame) {
      this.frame = this.createFrame();
      this.element.classList.remove("empty");
      this.element.replaceChildren(this.frame);
    }
    if (this.frame.src !== url) {
      this.frame.src = url;
    }
  }

  private createFrame() {
    const frame = document.createElement("iframe");
    frame.title = t("DBDraft diagram");
    frame.setAttribute("sandbox", SANDBOX);
    frame.referrerPolicy = "no-referrer";
    frame.loading = "lazy";
    return frame;
  }

  private source?: string;

  private isDark?: boolean;

  private frame?: HTMLIFrameElement;

  private timeout?: ReturnType<typeof setTimeout>;

  private request = 0;
}

/**
 * Builds the preview decorations for every DBDraft block in the document,
 * reusing the preview of a block that already had one so its frame is kept.
 *
 * @param doc the document.
 * @param previous the decorations before this change, mapped to the document.
 * @param isDark whether to use the dark theme.
 * @returns the decorations.
 */
function buildDecorations(
  doc: Node,
  previous: DecorationSet,
  isDark: boolean
): DecorationSet {
  const used = new Set<DBDraftPreview>();
  const decorations: Decoration[] = [];

  findBlockNodes(doc, true)
    .filter((block) => isDBDraft(block.node))
    .forEach((block) => {
      const end = block.pos + block.node.nodeSize;

      // A widget at the start of this block belongs to the block before it.
      const existing = previous
        .find(block.pos, end, (spec) => spec.preview instanceof DBDraftPreview)
        .filter(
          (decoration) =>
            decoration.from > block.pos && !used.has(decoration.spec.preview)
        )
        .pop();

      const preview: DBDraftPreview =
        existing?.spec.preview ?? new DBDraftPreview();
      used.add(preview);
      preview.update(block.node.textContent, isDark);

      decorations.push(
        Decoration.widget(end, () => preview.element, {
          preview,
          key: `dbdraft-${preview.id}`,
          side: -1,
          ignoreSelection: true,
          stopEvent: () => true,
        })
      );
    });

  return DecorationSet.create(doc, decorations);
}

/**
 * Whether a transaction changed a DBDraft block, or made a block become or
 * stop being one.
 *
 * @param tr the transaction.
 * @param oldState the state before the transaction.
 * @returns true if a DBDraft block may have changed.
 */
function touchesDBDraft(tr: Transaction, oldState: EditorState): boolean {
  let touched = false;
  const check = (node: Node) => {
    touched ||= isDBDraft(node);
    return !touched;
  };

  tr.mapping.maps.forEach((map, index) => {
    const before = tr.docs[index] ?? oldState.doc;
    const after = tr.docs[index + 1] ?? tr.doc;
    map.forEach((oldStart, oldEnd, newStart, newEnd) => {
      if (touched) {
        return;
      }
      before.nodesBetween(
        oldStart,
        Math.min(oldEnd, before.content.size),
        check
      );
      after.nodesBetween(newStart, Math.min(newEnd, after.content.size), check);
    });
  });
  return touched;
}

/**
 * A plugin that shows an interactive DBDraft diagram below each code block
 * with the "dbdraft" language. The source never leaves the browser except
 * inside the URL fragment of the sandboxed DBDraft frame.
 *
 * @param options.editor the editor the plugin belongs to.
 * @returns the plugin.
 */
export default function DBDraft({ editor }: { editor: Editor }) {
  const isDark = () => !!editor.props.theme?.isDark;

  return new Plugin<DecorationSet>({
    key: pluginKey,
    state: {
      init: (_, { doc }) =>
        buildDecorations(doc, DecorationSet.empty, isDark()),
      apply: (tr, decorations, oldState) => {
        if (!tr.docChanged) {
          return decorations;
        }

        const mapped = decorations.map(tr.mapping, tr.doc);
        return touchesDBDraft(tr, oldState)
          ? buildDecorations(tr.doc, mapped, isDark())
          : mapped;
      },
    },
    view: () => ({
      update: (view) => {
        // Follow theme changes, which do not go through a transaction.
        const dark = isDark();
        pluginKey
          .getState(view.state)
          ?.find()
          .forEach((decoration) => {
            if (decoration.spec.preview instanceof DBDraftPreview) {
              decoration.spec.preview.setTheme(dark);
            }
          });
      },
    }),
    props: {
      decorations(state) {
        return this.getState(state);
      },
    },
  });
}
