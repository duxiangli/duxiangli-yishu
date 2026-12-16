/** 传给 AI 面板的选区定位：附章节标题与文档内起止行号。 */
export interface SelectionReference {
  chapterTitle: string;
  from: number;
  to: number;
  startLine: number;
  endLine: number;
}
