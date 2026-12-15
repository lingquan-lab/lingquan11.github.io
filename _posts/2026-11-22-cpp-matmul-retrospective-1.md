---
layout: post
title: "矩阵乘法复盘（上）：只换循环顺序，快了9.38倍；分块却没赢"
date: 2026-11-22 20:34:00 +0800
categories: 项目实录
tags: [C++, 矩阵乘法, 性能优化]
image:
  path: /assets/img/posts/2026-11-22-cpp-matmul-retrospective-1/cover.webp
  alt: 分块相对 ikj 的速度：n=64/128/256，每种配置计时 5 次（2026-10-27 存档数据）
---

## 我想测的就两件事

上一篇《项目起点》里说过，我拿矩阵乘法练手，是因为它是AI Infra里GEMM优化的原点练习。教材上的理论分析我看了，没什么体感。所以这篇我不讲理论，就拿自己跑出来的计时数据回答两个问题：只换循环顺序，到底能差多少？分块真能再加速吗？

对照实验都在同一台机器上跑的：`Windows`、`Intel Core Ultra 7 255HX`、`Visual Studio 2026 18.11.1`（IDE版本）、`Release/x64`。`Day 4`至`Day 7`同机同硬件。有一处我当时没记：`MSVC toolset`的独立版本号没单独记录，这里就如实留白，不事后倒填。

计时我只包`C清零+乘法`，矩阵初始化和结果校验都放在计时外。每个配置测5次取中位数。`Day 5`测循环顺序时，我还把样本顺序做了奇偶交替（先`ijk`后`ikj`/先`ikj`后`ijk`），免得运行顺序本身带出偏差。

---

## 内存到底咋走的

C++二维数组按行连续存放。`B[k][j]`和`B[k][j+1]`在内存里紧挨着，`B[k][j]`和`B[k+1][j]`中间却隔着整整一行的`n`个元素。循环顺序一换，访存路线就完全是两回事了。

`ijk`是最内层扫`k`。`A[i][k]`顺着行往前走，`C[i][j]`固定不动，麻烦在`B[k][j]`：每算一步就得跨行跳`n`个元素，地址跳得大，也不连续。

`ikj`最内层扫`j`。`A[i][k]`在中间层就提前固定住了，`B[k][j]`和`C[i][j]`同时顺着行逐元素往后走，两路读写都贴着连续内存。

分块是另一回事。它只改变计算的组织顺序，不改变矩阵乘法的数学定义。拿2×2分块举例，结果矩阵左上角子块满足：

$$C_{00} = A_{00} \cdot B_{00} + A_{01} \cdot B_{10}$$

我原本指望的是：把大矩阵切成小块算，小块数据能留在近处反复复用。代价也很直接，原本3层循环变成6层循环，还得加边界切分判断，循环控制的开销全加上去了。后面数据会说这笔账划不划算。

---

## 代码里容易错的地方

### 循环顺序（`src/day05-ijk-ikj-benchmark.cpp`）

```cpp
for (int i = 0; i < n; ++i) {
    for (int k = 0; k < n; ++k) {
        const int aik = A[i][k];
        for (int j = 0; j < n; ++j) {
            C[i][j] += aik * B[k][j];
        }
    }
}
```

这几行把`A[i][k]`提前拎到`k`层循环里固定成标量，最内层`j`只做`C[i][j]`和`B[k][j]`的同向行遍历。

写`ikj`时有个极容易踩的坑：`C`必须在三层循环开始前一次性清零。要是误写在`k`循环里面，每进一次`k`就清零一次，前面算出来的部分和全被抹掉。

### 分块的边界

```cpp
int i_end = std::min(ii + block_size, n);
int k_end = std::min(kk + block_size, n);
int j_end = std::min(jj + block_size, n);
```

拿`n=70`、块大小`32`测试时，前两块各占32行，最后一块只剩6行，上界得靠`std::min(start + block_size, n)`收尾卡死。

这里我提醒自己分清一件事：「逻辑越界≠数组越界」。如果底层开的是固定大容量静态数组，下标超出`n`可能不会触发段错误崩溃，但已经读进了脏数据、算错了结果。程序不崩，不等于访问安全。

### 校验

每组实验我都过了`C[0][0]预期值+校验和+逐元素比对`三道检查。这篇涉及的105条正式记录（`Day 5`的30条+`Day 7`的75条）全部PASS，逐元素比对全部YES。完整源码、边界测试与原始CSV都在仓库：[github.com/lingquan11/cpp-matmul-performance](https://github.com/lingquan11/cpp-matmul-performance)。

---

## 数据：一个赢了，一个没赢

### 表1 循环顺序：`ijk`与`ikj`中位数耗时（`Day 5`，5次取中位数，单位ms）

| 阶n | ijk中位数 | ikj中位数 | ijk/ikj |
|---:|---:|---:|---:|
| 64 | 0.140724 | 0.020545 | 6.85× |
| 128 | 1.375541 | 0.162732 | 8.45× |
| 256 | 11.333944 | 1.207955 | 9.38× |

就换了两层循环顺序，64阶快了6.85倍，128阶快了8.45倍，256阶快了9.38倍。阶数越大，差距拉得越开。

不过这个比值不是常数。结论只适用于当前实现、当前机器（`Intel Core Ultra 7 255HX`）和64–256阶范围。

### 表2 分块：各配置中位数耗时（`Day 7`，5次取中位数，单位ms）

| 阶n | ijk | ikj | blocked_16 | blocked_32 | blocked_64 |
|---:|---:|---:|---:|---:|---:|
| 64 | 0.142012 | 0.021578 | 0.030522 | 0.024964 | 0.021118 |
| 128 | 1.162850 | 0.150144 | 0.231649 | 0.194287 | 0.166712 |
| 256 | 10.463860 | 1.154853 | 1.843587 | 1.573395 | 1.317015 |

### 表3 分块相对`ikj`的耗时变化（正数代表更慢）

| 阶n | blocked_16 | blocked_32 | blocked_64 |
|---:|---:|---:|---:|
| 64 | +41.4% | +15.7% | -2.1% |
| 128 | +54.3% | +29.4% | +11.0% |
| 256 | +59.6% | +36.2% | +14.0% |

分块这边结果不好看：**在当前实现与当前机器上，分块没有跑赢朴素`ikj`**。三种块大小里`blocked_64`最快，但也只在64阶比`ikj`快了2.1%，几乎打平。到了128阶反而慢11.0%，256阶慢14.0%。块切得越碎（`blocked_16`），掉速越狠。

我自己的理解是，64–256阶矩阵规模本来就不大，`ikj`已经把`B`和`C`拉成连续行访问了。再强行上分块，6层循环+`min`边界判断的额外开销，就把数据复用的收益吃掉了。

但这只是从代码结构看的解释，有条边界我得守住：**总耗时只能证明谁快谁慢，不能直接证明cache miss变多或变少**。要下硬件层面的机制定论，必须采集性能计数器证据。这篇里我没测计数器，就不硬编硬件归因。

---

## 最后把边界说清

分块几乎全线没赢`ikj`，仅64阶`blocked_64`微弱领先2.1%。这个负结果我不打算藏着，藏了这篇复盘就没参考价值了。问题出在当前规模下，算法收益没盖过循环控制成本。

适用范围也得限定死：这篇所有数字和结论只对当前C++实现、`Intel Core Ultra 7 255HX`平台、64–256阶成立，不能外推成「分块优化没用」。矩阵上到几千阶、换用寄存器分块或叠加SIMD向量化后，局部性收益完全可能反超循环开销。

环境记录有个缺口：当时只记了IDE版本`Visual Studio 2026 18.11.1`和`Release/x64`，漏记了`MSVC toolset`独立版本号。这篇不倒填版本号，如实留档。

还没做的也记一笔：编译选项对照（`/O2`与`/Od`）目前只跑了初步数据，SIMD向量化还没动手，留给《矩阵乘法复盘（下）》继续拆。

---

## 参考来源

* 实验仓库与原始CSV数据：[github.com/lingquan11/cpp-matmul-performance](https://github.com/lingquan11/cpp-matmul-performance)（含[`results/src/loop-order.cpp`](https://github.com/lingquan11/cpp-matmul-performance/blob/archive-2026-11-23/results/src/loop-order.cpp)（与原`src/day05-ijk-ikj-benchmark.cpp`同一份代码）、[`journey/archive/notes/day05-record.md`](https://github.com/lingquan11/cpp-matmul-performance/blob/archive-2026-11-23/journey/archive/notes/day05-record.md)、[`journey/archive/notes/day07-record.md`](https://github.com/lingquan11/cpp-matmul-performance/blob/archive-2026-11-23/journey/archive/notes/day07-record.md)及[`results/experiments/`](https://github.com/lingquan11/cpp-matmul-performance/tree/archive-2026-11-23/results/experiments)下原始CSV）。