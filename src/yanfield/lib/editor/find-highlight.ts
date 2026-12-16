import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { EditorView } from "@tiptap/pm/view";
import type { FindMatch } from "./find";

interface FindHighlightPayload {
  matches: FindMatch[];
  activeIndex: number;
}

export const findHighlightKey = new PluginKey<DecorationSet>("yanfieldFind");

/** 将目标文档位置滚动到正文可读区域内（避开吸顶工具栏）。 */
export function revealProsePosition(view: EditorView, position: number): void {
  const scrollHost = view.dom.closest("[data-prose-scroll]");
  if (scrollHost === null) return;
  const viewport = scrollHost.getBoundingClientRect();
  const caret = view.coordsAtPos(position);
  const stickyBar = scrollHost.querySelector(".sticky");
  const stickyHeight = stickyBar === null ? 0 : stickyBar.getBoundingClientRect().height;
  let drift = 0;
  if (caret.top < viewport.top + stickyHeight) {
    drift = caret.top - viewport.top - viewport.height / 2;
  } else if (caret.bottom > viewport.bottom) {
    drift = caret.top - viewport.top - viewport.height / 2;
  }
  if (drift !== 0) scrollHost.scrollTop += drift;
}

function markerFor(from: number, to: number, active: boolean): Decoration {
  return Decoration.inline(from, to, {
    class: active ? "yf-find-match yf-find-active" : "yf-find-match",
  });
}

export const FindHighlight = Extension.create({
  name: "yanfieldFind",
  addProseMirrorPlugins() {
    const key = findHighlightKey;
    return [
      new Plugin({
        key,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, oldSet) {
            const payload = tr.getMeta(key) as FindHighlightPayload | undefined;
            if (payload === undefined) return oldSet.map(tr.mapping, tr.doc);
            const markers = payload.matches.map((match, slot) =>
              markerFor(match.from, match.to, slot === payload.activeIndex),
            );
            return DecorationSet.create(tr.doc, markers);
          },
        },
        props: {
          decorations(state) {
            return key.getState(state);
          },
        },
      }),
    ];
  },
});
