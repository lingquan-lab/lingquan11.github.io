[English](#english) | [中文](#中文)

---

## English

# Lingquan · Engineering Notes (Blog Source)

Built with Jekyll and hosted on GitHub Pages. Pushing to `main` triggers an automatic deployment. Live site: https://lingquan11.github.io

## Content Structure

- Strictly technical posts, organized into two categories: **Project Records** (`项目实录`) and **Research Notes** (`深研自述`)
- Minimum bar: every post must include at least two of code, math, measured data, and first-principles breakdowns; non-technical writing stays off the site
- Six-part structure for new posts: problem and background, core principles, implementation or derivation, data and validation, pitfalls and scope limits, and references

## Publishing a New Post

1. Create `_posts/YYYY-MM-DD-short-english-slug.md`
2. Start with this front matter:

```yaml
---
layout: post
title: "文章标题"
date: YYYY-MM-DD HH:MM:SS +0800
categories: 项目实录
---
```

Use only `项目实录` (mapped to `Project Records` on English mirror posts) or `深研自述` (`Research Notes`).

3. Write the body in Markdown. Use `$$...$$` for display math, `$...$` for inline math, and explicit language tags on fenced code blocks
4. Commit and push; GitHub Pages deploys in roughly a minute

## Personal Writing Rules

- Write only about work I have actually done. When I hit a wall or haven't figured something out yet, document the exact sticking point as it stands
- Every performance number must specify the hardware, problem size, and measurement method. If a result can't be reproduced, it doesn't count
- Aim for roughly one post a week; staying consistent matters more than writing long
- Split new posts across the six-part structure using `##` headings (`###` for subsections) so the page generates a table of contents automatically; older posts stay as originally published

## Tag Vocabulary

Approved tags:

- C++
- 矩阵乘法
- 性能优化
- Agent
- 开源
- 数字IC
- 脉动阵列
- Git
- Docker

Usage: add `tags` right below `categories` in the front matter, e.g. `tags: [C++, 矩阵乘法, 性能优化]`.

Rules:

- Use existing tags from this list whenever possible
- Get the repo owner's approval before introducing a new tag, and add it to the list above before using it in a post
- Do not coin near-synonyms (e.g. `性能优化` already exists, so do not add `性能调优` or `优化`)

---

## 中文

# 零醛 · 技术实录（博客源码）

本站用Jekyll（静态站点生成器）构建，托管在GitHub Pages，推送到main分支即自动上线，地址：https://lingquan11.github.io

## 内容架构（定版）

- 纯技术博客，只设两栏：**项目实录**、**深研自述**
- 内容红线：每篇必须含代码、公式、数据、原理拆解中的至少两样，非技术内容不进站
- 单篇六段模板：问题与背景、核心原理、实现或推导、数据与验证、踩坑与边界、参考来源

## 怎么发新文章

1. 在`_posts/`目录新建文件，命名格式：`YYYY-MM-DD-英文短标题.md`
2. 文件头固定写：

```yaml
---
layout: post
title: "文章标题"
date: YYYY-MM-DD HH:MM:SS +0800
categories: 项目实录
---
```

分类只用「项目实录」或「深研自述」。

3. 正文用Markdown写，公式用`$$...$$`（行间）或`$...$`（行内），代码块标语言名
4. 提交并推送，约1分钟后上线

## 写作规矩（本人定）

- 只写真做过的，没想通的把卡点原样写出来
- 性能数字标机器、尺寸、测法，能复现才算数
- 一周一篇左右，不断更优先于写得长
- 新文章按六段模板用`##`小标题分段（每段一个`##`，段内细分用`###`），文章页会据此自动生成目录；存量文章不回改

## 标签词表

已批准标签：

- C++
- 矩阵乘法
- 性能优化
- Agent
- 开源
- 数字IC
- 脉动阵列
- Git
- Docker

写法：在文件头`categories`下一行加，例如`tags: [C++, 矩阵乘法, 性能优化]`。

规则：

- 新文章优先用词表内标签
- 确需新增，先报仓主批准，批准后补进本词表再用
- 不自创近义标签（如已有「性能优化」，不再用「性能调优」「优化」之类）
