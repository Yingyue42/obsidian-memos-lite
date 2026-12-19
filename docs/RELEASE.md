# 版本发布

[Release Memos 工作流](https://github.com/Yingyue42/obsidian-memos-lite/actions/workflows/release.yml)负责构建和发布 GitHub Release。使用仓库自带的 GITHUB_TOKEN，无需另配个人令牌。

## 发布新版本

以下用 1.0.1 举例。

1. 在项目根目录运行 `npm version 1.0.1 --no-git-tag-version`，同步更新 package.json 和 package-lock.json。
2. 将 manifest.json 的 version 改为 1.0.1，在 versions.json 增加与 minAppVersion 一致的条目，如 `"1.0.1": "1.8.7"`。保留旧版条目。
3. 可选写入 `docs/releases/1.0.1.md` 作为中文发布说明。缺省时由 GitHub 生成更新日志。
4. 运行 `node scripts/check-version.mjs`、`npm ci`、`npm test`、`npm run build`。将代码、版本文件和发布说明一起提交并推送至 main。
5. 在 Actions 页面检查结果。工作流会在该提交上创建标签和正式 Release，上传 main.js、manifest.json、styles.css 及含插件安装目录的 ZIP。GitHub 自动提供源码归档。

## 触发和重试

- 推送到 main 且改动 manifest.json 时触发。已发布的版本会跳过，不会覆盖已有附件。
- 也可以推送形如 `1.0.1` 的标签，必须与 manifest.json 中的版本完全一致，不能加 v。正常发布只需采用一种触发方式。
- 临时失败时可在 Actions 中重跑任务，或从 main 手动运行工作流。若同名标签已经指向其他提交，分支发布会停止。修复已发布版本时请递增版本号。
- 通过 [Releases](https://github.com/Yingyue42/obsidian-memos-lite/releases) 分发安装包。无需向 Obsidian 社区目录提交。
