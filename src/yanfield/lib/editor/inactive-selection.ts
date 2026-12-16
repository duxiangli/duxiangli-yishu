import { Extension } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

const INACTIVE_SELECTION_CLASS = "yf-inactive-selection";

/** 编辑器失焦时仍为当前选区绘制弱高亮，便于作者回看最近选中的正文。 */
export const InactiveSelection = Extension.create({
  name: "yanfieldInactiveSelection",
  addProseMirrorPlugins() {
    const hostEditor = this.editor;
    return [
      new Plugin({
        props: {
          decorations(state) {
            if (hostEditor.isFocused || state.selection.empty) return null;
            const { from, to } = state.selection;
            return DecorationSet.create(state.doc, [
              Decoration.inline(from, to, { class: INACTIVE_SELECTION_CLASS }),
            ]);
          },
        },
      }),
    ];
  },
});
