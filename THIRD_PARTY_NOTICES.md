# Third-party notices

## CHIME 中文热梗词典

- 数据源：https://raw.githubusercontent.com/yuboxie/chime/main/data/chime_full.json
- 项目：yuboxie/chime
- 许可：**MIT License**
- 使用方式：`scripts/build-chime-dict.mjs` 离线清洗（强制过滤 `profanity === true || offense === true`）后打包为
  `src/yanfield/lib/memes/data/chime-clean.json`，仅作为**只读浏览挑拣源**，不自动写入数据库。
