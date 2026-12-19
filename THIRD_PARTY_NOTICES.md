# Third-party notices

本文件说明易书（Yishu）随包分发的第三方开源组件与数据来源。构建产物中的
`THIRD_PARTY_NOTICES.txt` 会按实际打包的 npm 组件自动生成完整许可全文与 `bundle-manifest.json`。

## CHIME 中文热梗词典（离线索引）

- **上游仓库**：<https://github.com/yuboxie/chime>
- **数据源**：`https://raw.githubusercontent.com/yuboxie/chime/main/data/chime_full.json`
- **许可**：**MIT License**（完整条款见下）
- **打包方式**：`scripts/build-chime-dict.mjs` 做离线清洗后输出只读索引
  `src/yanfield/lib/memes/data/chime-clean.json`。
- **数据保留口径**：全量保留全部 **1,458** 条词条，不删除敏感条目，只保留 `profanity` / `offense`
  轻量敏感标记（其中 **176** 条敏感词条）；运行时默认按用户设置过滤展示（`hideSensitive=1` 时为
  **1,282** 条，`totalAll` 仍为 1,458），仅作为**只读浏览挑拣源**，不自动写入数据库。

### MIT License

```text
MIT License

Copyright (c) yuboxie/chime contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
