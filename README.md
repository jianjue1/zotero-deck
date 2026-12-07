# Zotero Desk

Zotero Desk 是在浏览器中运行的本机文献与笔记工作台。配对 Zotero 采集器后，可在一个界面中浏览个人库和可访问的群组库，查看文献、PDF 批注和笔记，并为文献添加本地评分和自定义字段。

## 主要功能

- **文献管理** · 按文库、分类和评分筛选，在紧凑表格中查看书目、PDF 批注和关联笔记。
- **笔记整理** · 浏览独立笔记和文献子笔记，按类别筛选，或用 Zotero 标签规则自动归类。
- **全文检索** · 支持中文关键词、引号短语和 RE2 正则表达式，可从结果跳转到对应笔记段落或批注。
- **快照导出** · 按全库、当前分类或搜索结果导出 ZIP，包内含 JSONL、分类结构和可用图片。
- **界面主题** · 使用 Material Design 3 浅色界面，支持预设与自定义主题色。

## 快速体验

需要 macOS 13 或更新版本、Node.js 22.23 或更新版本。接入正式文库还需要 Zotero 10。首次启动可从仓库内安装离线依赖。

```sh
git clone https://github.com/jianjue1/zotero-deck.git
cd zotero-deck
./样本库.command
```

打开 [本机工作台](http://127.0.0.1:27183/)。样本库无需配对 Zotero，数据保存在独立目录。如果端口已被占用，可改用 `ZOTERO_DESK_PORT=27184 ./样本库.command`，并打开 [备用地址](http://127.0.0.1:27184/)。

## 接入 Zotero

如果样本库正占用默认端口，先在运行它的终端按 `Ctrl+C`。然后在项目根目录构建采集器并启动正式工作台。

```sh
npm run build:plugin
./启动.command
```

1. 在 Zotero 的「工具 → 插件」菜单中选择「从文件安装插件」，安装生成的 `ZoteroDesk-Collector.xpi`。
2. 打开 [本机工作台](http://127.0.0.1:27183/)，点击左下角「同步状态 → 显示配对信息」。
3. 在 Zotero 的「工具 → Zotero Desk…」中输入显示的地址和配对码，等待首次同步完成。

## 数据与开发

正式数据默认保存在 `~/Library/Application Support/Zotero Desk`，样本库使用同级的 `Zotero Desk Demo`。本机服务仅监听 `127.0.0.1`。如需迁移、备份或恢复文库，请参阅 [使用与验收](使用与验收.md)。

```sh
npm ci --offline --ignore-scripts --no-audit --no-fund
npm test
```

源码按 Git 标签管理版本，可在 [GitHub 标签页](https://github.com/jianjue1/zotero-deck/tags) 查看各版本。
