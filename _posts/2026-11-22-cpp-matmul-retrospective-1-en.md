---
layout: post
title: "Matrix Multiplication Retrospective (1): Loop Order Alone Gave a 9.38× Speedup; Blocking Didn't Win"
date: 2026-11-22 20:34:00 +0800
categories: Project Records
tags: [C++, 矩阵乘法, 性能优化]
image:
  path: /assets/img/posts/2026-11-22-cpp-matmul-retrospective-1/cover.webp
  alt: "Speed of blocked variants relative to ikj at n=64/128/256, 5 timed runs per configuration (archived 2026-10-27 data)"
lang: en
permalink: /en/2026/11/22/cpp-matmul-retrospective-1/
---

## Two things I wanted to measure

As I mentioned in "Project Kickoff," I picked matrix multiplication to practice on because it is where GEMM optimization in AI infrastructure starts. Reading textbook derivations gave me no feel for the actual costs, so I skipped the theory review here and ran my own timings to answer two questions: how much difference does changing only the loop order make, and does cache blocking speed things up further?

Every comparison ran on the same machine: `Windows`, `Intel Core Ultra 7 255HX`, `Visual Studio 2026 18.11.1` (IDE version), `Release/x64`, across `Day 4` through `Day 7` on identical hardware. One detail I failed to record at the time was the standalone `MSVC toolset` version, so I am leaving it blank rather than backfilling it later.

The timer wraps only `zeroing C + multiplication`; matrix initialization and result verification stay outside the timed region. I ran each configuration 5 times and took the median. On `Day 5`, when benchmarking loop order, I also alternated the run order on odd and even trials (`ijk` then `ikj` vs. `ikj` then `ijk`) so execution order wouldn't bias the timings.

---

## How the loops walk through memory

A 2D array in C++ is laid out contiguously row by row: `B[k][j]` and `B[k][j+1]` sit right next to each other in memory, whereas `B[k][j]` and `B[k+1][j]` are separated by an entire row of `n` elements. Swapping the loop order completely changes the memory access pattern.

In `ijk` order, the innermost loop steps through `k`. `A[i][k]` moves sequentially along a row and `C[i][j]` stays put, so the trouble is `B[k][j]`: every step jumps across a row by `n` elements, striding through non-contiguous addresses.

In `ikj` order, the innermost loop steps through `j`. `A[i][k]` is held fixed in the middle loop, while `B[k][j]` and `C[i][j]` both advance element by element along their rows, keeping both read and write streams in contiguous memory.

Blocking is a different trade-off. It changes the evaluation order without changing the mathematical definition of matrix multiplication. With 2×2 blocks, for example, the top-left submatrix of the product satisfies:

$$C_{00} = A_{00} \cdot B_{00} + A_{01} \cdot B_{10}$$

When you slice a large matrix into small blocks, the hope is that each block stays nearby in cache for repeated reuse. The cost is just as direct: 3 nested loops turn into 6, plus bounds checks at block edges, piling on loop-control overhead. Whether that trade pays off comes down to the timings.

---

## Where the code is easy to get wrong

### Loop order (`src/day05-ijk-ikj-benchmark.cpp`)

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

Hoisting `A[i][k]` into a scalar in the `k` loop leaves the innermost `j` loop doing sequential row scans over `C[i][j]` and `B[k][j]`.

One trap is easy to hit when writing `ikj`: `C` must be zeroed once before all three loops begin. Putting the zeroing inside the `k` loop resets `C` on every `k` step and wipes out the partial sums accumulated so far.

### Block boundaries

```cpp
int i_end = std::min(ii + block_size, n);
int k_end = std::min(kk + block_size, n);
int j_end = std::min(jj + block_size, n);
```

When testing with `n=70` and block size `32`, the first two blocks take 32 rows each and the last block has only 6 rows left, so the upper bound at the tail has to be clamped with `std::min(start + block_size, n)`.

One distinction matters here: "logical out-of-bounds ≠ array out-of-bounds." If the underlying storage is a fixed large-capacity static array, an index past `n` might not trigger a segfault, yet it already reads garbage data and computes the wrong answer. No crash does not mean the access is safe.

### Verification

Every run went through three checks: `expected value of C[0][0] + checksum + element-by-element comparison`. Across all 105 logged runs (30 from `Day 5` + 75 from `Day 7`), every record returned PASS and every element-by-element check returned YES. Full source code, boundary tests, and raw CSVs are in the repository: [github.com/lingquan11/cpp-matmul-performance](https://github.com/lingquan11/cpp-matmul-performance).

---

## Results: loop order won, blocking didn't

### Table 1 Loop order: median runtimes of `ijk` vs `ikj` (`Day 5`, median of 5 runs, in ms)

| Size n | ijk median | ikj median | ijk/ikj |
|---:|---:|---:|---:|
| 64 | 0.140724 | 0.020545 | 6.85× |
| 128 | 1.375541 | 0.162732 | 8.45× |
| 256 | 11.333944 | 1.207955 | 9.38× |

Swapping two loop levels alone made `n=64` faster by 6.85×, `n=128` by 8.45×, and `n=256` by 9.38×. The larger the matrix, the wider the gap.

That ratio is not a constant, though. The result holds only for this implementation, this machine (`Intel Core Ultra 7 255HX`), and `n=64–256`.

### Table 2 Blocking: median runtime of each configuration (`Day 7`, median of 5 runs, in ms)

| Size n | ijk | ikj | blocked_16 | blocked_32 | blocked_64 |
|---:|---:|---:|---:|---:|---:|
| 64 | 0.142012 | 0.021578 | 0.030522 | 0.024964 | 0.021118 |
| 128 | 1.162850 | 0.150144 | 0.231649 | 0.194287 | 0.166712 |
| 256 | 10.463860 | 1.154853 | 1.843587 | 1.573395 | 1.317015 |

### Table 3 Runtime change of blocking relative to `ikj` (positive means slower)

| Size n | blocked_16 | blocked_32 | blocked_64 |
|---:|---:|---:|---:|
| 64 | +41.4% | +15.7% | -2.1% |
| 128 | +54.3% | +29.4% | +11.0% |
| 256 | +59.6% | +36.2% | +14.0% |

On this implementation and machine, blocking did not beat plain `ikj`. Out of the three block sizes, `blocked_64` came closest, edging past `ikj` by 2.1% at `n=64` (effectively a tie), then falling 11.0% behind at `n=128` and 14.0% behind at `n=256`. The smaller the block (`blocked_16`), the worse the slowdown.

From the code structure alone, `64×64` to `256×256` matrices are small to begin with, and `ikj` already streams through `B` and `C` row by row. Layering blocking on top adds 6 nested loops and `min` bounds checks, eating up whatever data-reuse gain blocking brings.

Still, I need to keep one boundary clear: total elapsed time only proves which version ran faster, not whether cache misses went up or down. Establishing the hardware mechanism takes hardware performance counters. I didn't collect counter data here, so I won't invent a hardware-level attribution.

---

## Scope and boundaries

Blocking lost to `ikj` almost across the board, aside from `blocked_64` coming in 2.1% ahead at `n=64`. I'm leaving this negative result in plain sight because hiding it would make the retrospective useless. At these sizes, the locality gain simply didn't cover the loop-control cost.

The scope has to stay tight too: every number and conclusion here applies only to this C++ implementation on an `Intel Core Ultra 7 255HX` at `n=64–256`. None of it generalizes to "cache blocking doesn't work." Once `n` grows into the thousands, or once register blocking and SIMD vectorization enter the picture, the locality payoff can easily outweigh loop overhead.

There is also one gap in my environment log: I wrote down the IDE version (`Visual Studio 2026 18.11.1`) and `Release/x64`, but missed the standalone `MSVC toolset` version. I am archiving that omission as-is rather than backfilling a version number.

Two items remain for later: my compiler-flag comparison (`/O2` vs `/Od`) only has preliminary runs so far, and I haven't started SIMD vectorization yet. Both are unpacked in "Matrix Multiplication Retrospective (3)."

---

## References

* Experiment repository and raw CSV data: [github.com/lingquan11/cpp-matmul-performance](https://github.com/lingquan11/cpp-matmul-performance) (including [`results/src/loop-order.cpp`](https://github.com/lingquan11/cpp-matmul-performance/blob/archive-2026-11-23/results/src/loop-order.cpp), identical to the original `src/day05-ijk-ikj-benchmark.cpp`; [`journey/archive/notes/day05-record.md`](https://github.com/lingquan11/cpp-matmul-performance/blob/archive-2026-11-23/journey/archive/notes/day05-record.md); [`journey/archive/notes/day07-record.md`](https://github.com/lingquan11/cpp-matmul-performance/blob/archive-2026-11-23/journey/archive/notes/day07-record.md); and the raw CSVs under [`results/experiments/`](https://github.com/lingquan11/cpp-matmul-performance/tree/archive-2026-11-23/results/experiments)).
