---
layout: post
title: "Matrix Multiplication Retrospective (1): Loop Order Alone Made It 9.38× Faster; Blocking Didn't Win"
date: 2026-11-22 20:34:00 +0800
categories: Project Records
tags: [C++, 矩阵乘法, 性能优化]
image:
  path: /assets/img/posts/2026-11-22-cpp-matmul-retrospective-1/cover.webp
  alt: "The speed of blocking relative to ikj: n=64/128/256, each configuration timed 5 times (archived data from 2026-10-27)"
lang: en
permalink: /en/2026/11/22/cpp-matmul-retrospective-1/
---

## 1. Problem and Background

Continuing from the previous post, "Project Kickoff": I chose matrix multiplication as practice because it is the origin exercise for GEMM optimization in AI Infra. Just reading the theoretical analysis in textbooks gives no feel for it, so this post does only one thing — use real timing data to answer two questions: ①How much difference can changing only the loop order make? ②Can blocking really speed it up further?

All the comparison experiments were run on the same machine: `Windows`, `Intel Core Ultra 7 255HX`, `Visual Studio 2026 18.11.1` (IDE version), `Release/x64` (`Day 4` to `Day 7` on the same machine and same hardware; the standalone `MSVC toolset` version number was not recorded separately at the time, and is honestly left blank here). The timing methodology was pinned down uniformly: only `zeroing C + multiplication` is inside the timed region; matrix initialization and result verification are all outside the timing. Each configuration was measured 5 times and the median taken. On `Day 5`, when measuring loop order, the sample order was also alternated between odd and even runs (`ijk` first then `ikj` / `ikj` first then `ijk`) to guard against bias from run order.

---

## 2. Core Principle: How Memory Is Actually Traversed

A C++ two-dimensional array is stored contiguously by rows: `B[k][j]` and `B[k][j+1]` sit right next to each other in memory, while between `B[k][j]` and `B[k+1][j]` there is a whole row of `n` elements. Change the loop order, and the memory access route changes completely:

* **`ijk` order**: the innermost loop sweeps `k`. `A[i][k]` walks forward along the row and `C[i][j]` stays fixed, but `B[k][j]` has to jump across rows by `n` elements at every step — large, discontinuous address jumps.
* **`ikj` order**: the innermost loop sweeps `j`. `A[i][k]` is pinned down in advance at the middle level, and `B[k][j]` and `C[i][j]` both walk forward element by element along the row — both read/write streams hug contiguous memory.

Now look at blocking. Blocking only changes the organizational order of the computation; it does not change the mathematical definition of matrix multiplication. Take 2×2 blocking as an example: the top-left sub-block of the result matrix satisfies:

$$C_{00} = A_{00} \cdot B_{00} + A_{01} \cdot B_{10}$$

Cutting a large matrix into small blocks to compute, the expected benefit is keeping the small blocks' data nearby for repeated reuse; but the cost is just as direct — the original 3 loops become 6 loops, plus boundary-splitting checks, so all the loop control overhead gets added on.

---

## 3. Key Implementation and Correctness Boundaries

### Loop-Order Core Code (`src/day05-ijk-ikj-benchmark.cpp`)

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

These lines hoist `A[i][k]` into the `k`-level loop in advance and pin it as a scalar, so the innermost `j` loop only does same-direction row traversals of `C[i][j]` and `B[k][j]`. There is a very easy pitfall when writing `ikj`: `C` must be zeroed once, before the three loops start. If it is mistakenly written inside the `k` loop, zeroed once per entry into `k`, all the partial sums computed before get wiped away.

### Blocking Boundary Control

```cpp
int i_end = std::min(ii + block_size, n);
int k_end = std::min(kk + block_size, n);
int j_end = std::min(jj + block_size, n);
```

When testing with `n=70` and block size `32`, the first two blocks take 32 rows each and the last block has only 6 rows left, so the upper bound must be pinned down with `std::min(start + block_size, n)` at the tail. Here one distinction must be made clear: "logical out-of-bounds ≠ array out-of-bounds". If the underlying storage is a fixed large-capacity static array, an index beyond `n` may not trigger a segmentation fault crash, but dirty data has already been read in and the result computed wrong — a program not crashing does not mean the access is safe.

### Triple Verification

Every experiment group passed three checks: `expected value of C[0][0] + checksum + element-by-element comparison`. All 105 formal records involved in this post (30 from `Day 5` + 75 from `Day 7`) are PASS, and all element-by-element comparisons are YES. The complete source code, boundary tests, and raw CSVs are in the repository: [github.com/lingquan11/cpp-matmul-performance](https://github.com/lingquan11/cpp-matmul-performance).

---

## 4. Measured Data and Dissecting the Negative Result

### Table 1 Loop order: median runtimes of `ijk` vs `ikj` (`Day 5`, median of 5 runs, in ms)

| Order n | ijk median | ikj median | ijk/ikj |
|---:|---:|---:|---:|
| 64 | 0.140724 | 0.020545 | 6.85× |
| 128 | 1.375541 | 0.162732 | 8.45× |
| 256 | 11.333944 | 1.207955 | 9.38× |

Changing only the order of two loop levels made order 64 faster by 6.85×, order 128 by 8.45×, and order 256 by 9.38× — the larger the order, the wider the gap opens. But this ratio is not a constant; the conclusion applies only to the current implementation, the current machine (`Intel Core Ultra 7 255HX`), and the 64–256 order range.

### Table 2 Blocking: median runtime of each configuration (`Day 7`, median of 5 runs, in ms)

| Order n | ijk | ikj | blocked_16 | blocked_32 | blocked_64 |
|---:|---:|---:|---:|---:|---:|
| 64 | 0.142012 | 0.021578 | 0.030522 | 0.024964 | 0.021118 |
| 128 | 1.162850 | 0.150144 | 0.231649 | 0.194287 | 0.166712 |
| 256 | 10.463860 | 1.154853 | 1.843587 | 1.573395 | 1.317015 |

### Table 3 Change in runtime of blocking relative to `ikj` (positive means slower)

| Order n | blocked_16 | blocked_32 | blocked_64 |
|---:|---:|---:|---:|
| 64 | +41.4% | +15.7% | -2.1% |
| 128 | +54.3% | +29.4% | +11.0% |
| 256 | +59.6% | +36.2% | +14.0% |

The core conclusion is direct: **on the current implementation and the current machine, blocking did not beat naive `ikj`**. Among the three block sizes, `blocked_64` was the fastest, but even it was only 2.1% faster than `ikj` at order 64 (essentially a tie); at order 128 it was instead 11.0% slower, and at order 256, 14.0% slower — the finer the blocks are cut (`blocked_16`), the harder the speed falls.

Looking at the code structure, matrices of order 64–256 are not large to begin with, and `ikj` already turns accesses to `B` and `C` into contiguous row accesses; forcing blocking on top adds the extra overhead of 6 loops + `min` boundary checks, which eats up the data-reuse benefit. But an interpretive boundary must be held here: **total runtime can only prove who is faster or slower; it cannot directly prove whether cache misses increased or decreased**. To draw a mechanism-level conclusion about the hardware, performance counter evidence must be collected — this post did not measure counters, so no hardware attribution is fabricated.

---

## 5. Pitfall Log and Conclusion Boundaries

* **The negative result, stated plainly**: blocking lost to `ikj` almost across the board (only `blocked_64` at order 64 edged ahead by a weak 2.1%). The problem is that at the current scale, the algorithmic benefit does not cover the loop control cost; hiding it would make this retrospective worthless as a reference.
* **Strictly limited scope**: all numbers and conclusions in this post hold only for the current C++ implementation, the `Intel Core Ultra 7 255HX` platform, and orders 64–256. They cannot be extrapolated into "blocking optimization is useless" — once matrices reach thousands of orders, or register blocking or SIMD vectorization is layered on, the locality benefit could well overtake the loop overhead.
* **Gap in the environment record**: at the time, only the IDE version `Visual Studio 2026 18.11.1` and `Release/x64` were recorded; the standalone `MSVC toolset` version number was missed. This post does not backfill the version number and archives it as-is.
* **Left for the next post**: the compiler-option comparison (`/O2` vs `/Od`) has only preliminary data so far, and SIMD vectorization has not been started yet — left for "Matrix Multiplication Retrospective (3)" to take apart next.

---

## 6. References

* Experiment repository and raw CSV data: [github.com/lingquan11/cpp-matmul-performance](https://github.com/lingquan11/cpp-matmul-performance) (including [`results/src/loop-order.cpp`](https://github.com/lingquan11/cpp-matmul-performance/blob/archive-2026-11-23/results/src/loop-order.cpp) (the same code as the original `src/day05-ijk-ikj-benchmark.cpp`), [`journey/archive/notes/day05-record.md`](https://github.com/lingquan11/cpp-matmul-performance/blob/archive-2026-11-23/journey/archive/notes/day05-record.md), [`journey/archive/notes/day07-record.md`](https://github.com/lingquan11/cpp-matmul-performance/blob/archive-2026-11-23/journey/archive/notes/day07-record.md), and the raw CSVs under [`results/experiments/`](https://github.com/lingquan11/cpp-matmul-performance/tree/archive-2026-11-23/results/experiments)).
