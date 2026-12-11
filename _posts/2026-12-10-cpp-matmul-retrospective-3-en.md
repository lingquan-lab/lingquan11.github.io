---
layout: post
title: "Matrix Multiplication Retrospective (3): From Measurement Methodology to AVX2 Assembly Analysis"
date: 2026-12-10 11:05:00 +0800
categories: Project Records
tags: [C++, 矩阵乘法, 性能优化]
lang: en
permalink: /en/2026/12/10/cpp-matmul-retrospective-3/
---

Over the past month or so, I ran a series of progressive performance experiments on integer matrix multiplication in C++ (repository: `cpp-matmul-performance`), testing four variables in turn: loop order, blocking, compiler options, and SIMD vectorization.

The purpose of this article is not to list optimization tricks, but to lay out the entire derivation and verification process in logical order: what hypothesis each step set out to verify, how the experiment controlled its variables, what the measured data was, why counterintuitive results appeared, and what the existing data can and cannot prove.

First, the experimental environment. All measured data below represents only this machine under specific conditions, and does not generalize directly to other hardware platforms:

* System and processor: Windows, Intel Core Ultra 7 255HX
* Cache specifications (measured with Coreinfo64): L1D comes in two variants, 48KB (12-way) and 32KB (8-way); L1I is 64KB in both cases; L2 comes in two variants, 3MB (12-way) and 4MB (16-way); L3 is 30MB; the cache line is uniformly 64 bytes
* Compiler: Visual Studio 2026 (18.11.1), MSVC 19.51.36260 x64; this machine's default code page is 936, so compiling UTF-8 source files requires the `/utf-8` flag, otherwise warning C4819 is triggered and compilation fails with C1018



---

## 1. Experimental Prerequisites: First Get "Correct" and "Measured Accurately" Right

Before comparing any optimization technique, two prerequisites must be satisfied: first, the optimized version must be mathematically exactly equivalent to the baseline; second, the timing differences must genuinely come from algorithmic or compiler changes, not from measurement error or from the compiler optimizing away useless computation. If these two prerequisites do not hold, the performance data that follows has no analytical value.

### 1. Time-Complexity vs. Actual-Runtime Boundaries

For the naive triple loop over two `n×n` square matrices, the outer loop `i` iterates over `n` rows, the middle loop `j` over `n` columns, and the inner loop `k` performs `n` multiply-adds, so the dominant term of the core computation is `n³` (initializing `C` is `O(n²)` and does not change the order). When the side length doubles from `n` to `2n`, the amount of computation grows by a factor of `(2n)³/n³=8`.

A logical boundary needs to be made clear up front: the factor of 8 is only the theoretical growth factor in the number of multiply-add operations; it does not mean the actual running time is also 8×. Actual runtime is jointly affected by cache hierarchy, compiler optimizations, and system scheduling, and must be determined experimentally.

### 2. Layered Design of Correctness Checking

To prevent optimizations from introducing subtle logic errors, correctness checking is divided into three layers:

* Special-matrix checks: in the early 2×2 verification stage, the zero matrix and the identity matrix were used to confirm that the basic accumulation logic is correct
* Checksum: sum the result matrix `C` (later large-matrix versions added positional weights), for quickly screening out obvious errors; however, different matrices can produce the same checksum, so it cannot serve as a correctness proof on its own
* Element-by-element comparison: after timing finishes, compare the result matrix item by item against an independently computed reference matrix; this is the final criterion



In addition, when writing automated tests later on, I introduced a **fault injection** mechanism: after confirming that all tests `PASS`, deliberately break a core boundary condition (for example, corrupt the blocking truncation or delete the SIMD tail loop), confirm that the tests clearly report `FAIL`, and then revert. The purpose of this step is to verify that the tests themselves are effective, rather than passing vacuously because a condition was accidentally omitted.

### 3. Constraints on the Timing Methodology

All comparison experiments follow these timing rules, to compress measurement noise as much as possible:

* The clock source is uniformly the monotonic clock `std::chrono::steady_clock`
* The timed interval wraps only the zeroing of `C` and the matrix multiplication itself; input initialization, checksums, element-by-element comparison, and output are all kept outside the timed region
* A warm-up or pilot run is performed before formal measurement; for early small matrices, a single run is too short, so the repetition count is computed dynamically from the pilot timing to bring each sample's total duration to around 100ms before averaging per run; each configuration is measured with 5 samples and the median is taken
* Core functions are marked `NOINLINE`, and after timing finishes the result matrix `C` is read (for the checksum, or accumulated into a `sink` output), to prevent the compiler from performing dead-code elimination
* Abnormally high samples are retained, not discarded (for example, in Experiment 01 at `n=128` one sample was clearly elevated; the original value is preserved in the CSV)



---

## 2. Variable One: Loop Order (`ijk` vs. `ikj`)

### 1. Problem and Theoretical Basis

With the algorithm's computational cost completely unchanged, how much does the runtime change if we only swap the middle and inner loop order (`ijk` changed to `ikj`, with the zeroing of `C` hoisted out of the loops to avoid overwriting accumulated values every time the `k` loop is entered)?

Derivation from the memory layout: two-dimensional arrays in C++ are stored contiguously by row. Taking `int B[256][256]` as an example, each `int` occupies 4 bytes; if the address of `B[0][0]` is `p`, then the address of `B[i][j]` is `p+(i×256+j)×4`, and the starting addresses of adjacent rows differ by 1024 bytes. Combined with this machine's 64-byte cache line, one cache line can hold 16 consecutive `int` values.

Comparing the inner-loop memory access patterns of the two orders:

* In `ijk`, the inner variable is `k`; accessing `B[k][j]` strides by 1024 bytes each step, and the other 15 elements pulled into the cache line cannot be directly reused within the current inner loop
* In `ikj`, `A[i][k]` is first extracted into the local variable `aik`; the inner variable is `j`, and accesses to `B[k][j]` and `C[i][j]` increase contiguously with a stride of 4 bytes, matching spatial locality



### 2. Experimental Design and Measured Data

In Experiment 01, `n=64, 128, 256` were tested within the same program, with 5 samples per configuration; odd-numbered samples measured `ijk` first and then `ikj`, and even-numbered samples reversed the order, to cancel out any bias from a fixed testing order. All 30 records passed element-by-element verification; the median results are as follows:

| Size n | ijk median (ms) | ikj median (ms) | ijk÷ikj |
| --- | --- | --- | --- |
| 64 | 0.140724 | 0.020545 | 6.85× |
| 128 | 1.375541 | 0.162732 | 8.45× |
| 256 | 11.333944 | 1.207955 | 9.38× |

Conclusion: `ikj` is 6.85–9.38× faster than `ijk` at all three sizes, and the larger the matrix, the more pronounced the gap.

### 3. Attribution Boundaries

A strict distinction between "correlation" and "proof" is needed here: the measurement that `ikj` is faster **cannot by itself prove that it has fewer cache misses**. Wall-clock time is a composite result; besides cache hit rate, it also includes contributions from hardware prefetching and compiler optimizations (for example, contiguous access is more easily auto-vectorized by the compiler). Without hardware performance counter data, cache locality is only an explanation consistent with theoretical expectations, not direct empirical evidence.

---

## 3. Variable Two: Cross-Validation of Blocking and Compiler Options

### 1. Problem and Implementation Details

Since `ikj` exploits contiguous in-row access, the next question is: on top of `ikj`, can six-loop blocking (the outer loops split by `ii, jj, kk`, keeping `ikj` inside each block) further accelerate things by limiting the working set to improve temporal locality?

When implementing blocking, sizes that are not evenly divisible must have their upper bounds truncated with `min(start+b, n)` in all three dimensions. Taking `n=70, b=32` as an example, the starting points are 0, 32, 64 in turn; the last block's valid indices run from 64 to 69, with the end bound at 70. Early code used a fixed-capacity `256×256` static array; if the truncation were omitted, index 70 would not exceed the actually allocated array bounds, so the program would not crash — but it would already be illegally reading and writing memory outside the valid matrix. Therefore, **the program not crashing does not mean memory access is safe**; non-divisible cases must be covered by boundary tests and sentinel-value checks.

### 2. Experiment 02 Measurements: Blocking Is Actually Slower at Small Sizes

At `n=64, 128, 256`, `ijk`, `ikj`, and blocking with `b=16, 32, 64` were compared within the same round (rotating the starting algorithm each round); all 75 records passed element-by-element verification, and the `n=70, b=32` boundary test was passed separately. The median runtime change of each blocked version relative to `ikj` is as follows (positive numbers mean slower):

| Size n | ikj median (ms) | b=16 vs. ikj | b=32 vs. ikj | b=64 vs. ikj |
| --- | --- | --- | --- | --- |
| 64 | 0.021578 | +41.4% | +15.7% | -2.1% |
| 128 | 0.150144 | +54.3% | +29.4% | +11.0% |
| 256 | 1.154853 | +59.6% | +36.2% | +14.0% |

The result is counterintuitive: except for `n=64, b=64`, which degenerates to a single block and is essentially on par with `ikj` (the sample intervals overlap), every other configuration is slower than `ikj`, and the smaller the block, the slower it is.

### 3. Cross-Validation: Ruling Out Compiler-Option Interference (Experiment 03)

To confirm whether the above results were influenced by compiler optimization settings, Experiment 03 used the same `blocking.cpp`, compiled separately with MSVC `/O2` (optimizations on) and `/Od` (optimizations off), and ran 4 rounds in the order `O2→Od→Od→O2`, for a total of 300 samples, all passing verification. Taking the `n=256` medians (in ms) as an example:

| Algorithm | Round 1 /O2 | Round 2 /Od | Round 3 /Od | Round 4 /O2 |
| --- | --- | --- | --- | --- |
| ijk | 11.605525 | 30.871325 | 31.627375 | 13.034925 |
| ikj | 1.311551 | 24.826940 | 22.779040 | 1.326341 |
| blocked_64 | 1.480290 | 25.243020 | 22.457640 | 1.492861 |

This comparison yields two clear conclusions, and raises one new question:

1. **Under `/O2`, blocking is still slower than `ikj`; Experiment 02's conclusion holds.** The reason can be computed directly from the working set versus hardware cache capacity: at `n=256`, a single `int` matrix is `256×256×4B=256KB`, and the total working set of the three matrices is only 768KB. This machine's 255HX has 3–4MB of L2 cache and 30MB of L3. The entire working set already resides fully in L2, with no significant capacity misses; forcing blocking at this point yields no additional reuse benefit, and instead adds three levels of outer-loop control overhead and shortens the inner loop, making smaller blocks slower.


2. **A new problem surfaces**: after switching to `/Od`, `ijk` slows down by only about 2.5–2.7× (from about 12ms to 31ms), while `ikj` slows down by about 17–19× (from about 1.3ms to 22.8–24.8ms), and the gap between them shrinks dramatically from nearly 9× to about 1.3×. This shows that `/O2` applies far stronger low-level optimization to `ikj` than to `ijk`; the specific mechanism cannot be guessed at, and must be verified later by examining the compiler's vectorization report and the assembly.



---

## 4. Pushing to Larger Scales: Overflow Proof and a Performance Diagnosis Framework

Since the `n=256` working set is far smaller than the L2 and L3 caches, observing the cache capacity wall and the true behavior of SIMD requires scaling up to `n≤2048`, and refactoring the static two-dimensional arrays into one-dimensional `std::vector<int>` in row-major order (index `i*n+j`), i.e., `large-matrix.hpp`.

Before writing the large-matrix tests, two foundational problems must be solved first: the integer overflow risk at large scales, and the theoretical tools for analyzing the performance data later.

### 1. Integer Overflow Derivation for n=2048

The early initialization formula `A[i][j]=i+j+1` inevitably overflows 32-bit signed `int` at `n=2048`, so I changed `fill_inputs` to:

```cpp
a_row[j] = (i * 3 + j * 5) % 9 - 4;
b_row[j] = (i * 7 + j * 2 + 1) % 9 - 4;

```

The no-overflow proof is completed in four steps, ensuring that both the final result and all intermediate computations are legal:

1. Single-element range: `i,j∈[0,n-1]` are both non-negative integers; the modulo-9 result lies strictly within `[0,8]`, and after subtracting 4, all elements of `A` and `B` fall in `[-4,4]`.
2. Single-term product bound: from `|A[i·n+k]|≤4` and `|B[k·n+j]|≤4`, the absolute value of a single product term is at most `4×4=16`.
3. Accumulation result and partial-sum bound: at `n=2048`, each element of `C` is the sum of 2048 terms. By the triangle inequality, for any first `m` terms (`1≤m≤2048`), the partial sum satisfies `|∑A_ik·B_kj|≤∑|A_ik·B_kj|≤16m≤16×2048=32768`; therefore not only is the final result safe, but the accumulation can never exceed the bound midway either.
4. Initialization intermediate-value bound: at `n=2048`, i.e., `i,j≤2047`, the maximum values before the modulo are `2047×3+2047×5=16376` and `2047×7+2047×2+1=18424` respectively, both far below the 32-bit signed `int` limit of `2147483647`.



After implementing the large-matrix versions `matmul_ikj` and `matmul_blocked`, correctness tests covered cases such as `n=1`, the non-divisible `n=1000, b=64`, and block-larger-than-matrix `n=64, b=100`, and were validated by fault injection that corrupted the blocking boundary.

### 2. Establishing the Boundaries of CPU Performance Analysis

Before entering the SIMD experiments, I systematically went through CPU microarchitecture diagnostic models, and clarified several conceptual boundaries that are easily confused when analyzing performance data:

* The basic runtime model is `T≈I/(IPC×F)` (with `CPI=1/IPC`); the dynamic instruction count `I`, instructions per cycle `IPC`, and effective frequency `F` must be aligned to the same target and statistical interval, and model-derived values cannot substitute for wall-clock measurements
* The LLC miss rate is a relative ratio, while the miss count is an absolute number; a falling miss rate does not guarantee a falling total miss count, which must be checked against the total access volume
* Bandwidth saturation and bandwidth contention are not equivalent; rising bandwidth utilization and a falling Memory Bound can occur simultaneously; the actual memory-level parallelism (MLP) is limited by data dependencies and does not equal the hardware's theoretical maximum
* Pipeline Slots in the Top-down model (`TotalSlots=Cycles×SlotsPerCycle`) are not CPU cycles, nor can they be directly equated to "how many cycles were stalled"; SMT sibling threads on the same core compete for the front end, ROB, and execution ports, while different physical cores may still share the LLC and memory controller



This framework makes clear what conclusions wall-clock time alone can and cannot support, and provides the analytical dimensions for dissecting the SIMD bottleneck in the next step.

---

## 5. Variable Three: SIMD Vectorization and Assembly-Level Attribution

To answer the question left over from Section 3 (what exactly `/O2` did to `ikj`), and to verify the actual benefit of 8-wide 32-bit integer AVX2 vectorization, I designed Experiment 05.

### 1. Handwritten AVX2 Implementation and Boundary Checking

A 256-bit register `__m256i` can hold 8 32-bit `int` values at once. In `matmul_ikj_avx2`, the outer loop broadcasts `A[i][k]` to 8 lanes via `_mm256_set1_epi32`, and the inner `j` loop steps 8 elements at a time, performing unaligned loads, 32-bit integer multiplication, addition-accumulation, and write-back; when fewer than 8 elements remain, a scalar tail loop fills in the rest:

```cpp
const __m256i a_vec = _mm256_set1_epi32(aik);
const int* b_row = B.data() + k * n;

int j = 0;
for (; j + 8 <= n; j += 8) {
    __m256i c_vec = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(c_row + j));
    __m256i b_vec = _mm256_loadu_si256(reinterpret_cast<const __m256i*>(b_row + j));
    __m256i prod = _mm256_mullo_epi32(a_vec, b_vec);
    c_vec = _mm256_add_epi32(c_vec, prod);
    _mm256_storeu_si256(reinterpret_cast<__m256i*>(c_row + j), c_vec);
}

for (; j < n; ++j) {
    c_row[j] += aik * b_row[j];
}

```

The correctness tests selected four typical lengths: `n=5` (pure tail, never enters the vector loop), `n=39` (7 tail elements), `n=64` (evenly divisible, no tail), and `n=1001` (large size, 1 tail element). A fault injection was also performed — after deleting the tail loop, `n=1001` immediately reported `FAIL`, and after restoring it, CI passed.

### 2. Locking In Predictions Before Measuring

To avoid reverse-engineering explanations from the data after the fact, I committed `prediction.md` separately before running the measurements, stating the expected speedup of handwritten `ikj_avx2` relative to the default `/O2` version of `ikj`, along with the reasoning:

* `n=512`: predicted **2.0–3.5×** faster. A single matrix is 1MB and the working set basically stays in cache, leaning compute-bound; the assumption was that the default `/O2` would use at most 128-bit SSE2 (4-wide), or even conservatively degrade due to pointer aliasing, while handwritten AVX2 would steadily run 256-bit 8-wide
* `n=1024`: predicted **1.5–2.5×** faster. The three matrices total 12MB, beginning to strain L2/L3 cache bandwidth; the memory-access share rises, partially offsetting the compute gain
* `n=2048`: predicted **1.1–1.6×** faster. The three matrices total 48MB, exceeding the 30MB L3 capacity; since no blocking is applied, computing each row of `C` requires re-scanning 16MB of `B` from main memory, making it memory-bandwidth-bound and narrowing the speedup substantially



### 3. Experiment 05 Measured Data

Measurement conditions: pinned to P-core logical processor 0 (mask 1), each configuration in a separate process, 1 warm-up run, 5 formal runs with the median taken; integer throughput computed as `GOPS=2·n³/median time` (since the data type is `int`, this is not called GFLOPS). Three configurations are compared: `ikj(/O2)`, `ikj(/O2 /arch:AVX2)`, and handwritten `ikj_avx2(/O2 /arch:AVX2)`:

| Size n | ikj(/O2) GOPS (ms) | ikj(/O2 /arch:AVX2) GOPS (ms) | ikj_avx2(/O2 /arch:AVX2) GOPS (ms) | Handwritten ÷ /O2 |
| --- | --- | --- | --- | --- |
| 512 | 27.953(9.603) | 42.861(6.263) | 33.454(8.024) | 1.20× |
| 1024 | 20.763(103.430) | 26.281(81.711) | 24.488(87.695) | 1.18× |
| 2048 | 8.138(2110.949) | 11.490(1495.190) | 9.108(1886.271) | 1.12× |

The data presents two key facts:

1. Handwritten 8-wide AVX2 is only 1.12–1.20× faster than the default `/O2`, far below 8×, and at `n=512` and `n=1024` it falls clearly below the predicted ranges.
2. At all three sizes, handwritten `ikj_avx2` is slower than the compiler-auto-vectorized `ikj(/O2 /arch:AVX2)`, trailing by about 9.4 GOPS at `n=512`.



### 4. Layer-by-Layer Attribution Based on the Vectorization Report and Assembly

To explain the above data, one cannot stop at the C++ source level; MSVC's `/Qvec-report` output and the generated `.asm` assembly code must be examined.

First, the vectorization report: with or without `/arch:AVX2`, at line 32 of `large-matrix.hpp` (the inner `j` loop of `matmul_ikj`), the compiler explicitly reports:

```text
large-matrix.hpp(32) : info C5001: 循环已向量化

```

Next, compare the core loop `$LL10@matmul_ikj` in the two assembly outputs:

In `large-matrix-o2.asm`, generated with the default `/O2`, the compiler first inserts a runtime pointer-overlap check (confirming that the `c_row` and `b_row` ranges have no aliasing conflict), and after it passes, enters a **128-bit SSE (4-wide) + 4-way unrolled** main loop that processes 16 `int` values per iteration with `add eax, 16`:

```asm
$LL10@matmul_ikj:
	movsxd	rcx, eax
	add	eax, 16
	movdqu	xmm0, XMMWORD PTR [r8+rcx*4]
	movdqu	xmm1, XMMWORD PTR [r9+rcx*4]
	movdqu	xmm2, XMMWORD PTR [r9+rcx*4+16]
	pmulld	xmm1, xmm3
	paddd	xmm1, xmm0
	movdqu	XMMWORD PTR [r8+rcx*4], xmm1
	; 紧接着顺序展开 +16, +32, +48 三组128位运算

```

In `large-matrix-avx2.asm`, generated with `/O2 /arch:AVX2`, the compiler generates a **256-bit AVX2 (8-wide) + 4-way unrolled** main loop that processes 32 `int` values per iteration with `add eax, 32`, and fuses the memory reads directly into the memory operands of `vpmulld` and `vpaddd`:

```asm
$LL10@matmul_ikj:
	movsxd	rcx, eax
	add	eax, 32
	vpmulld	ymm1, ymm3, YMMWORD PTR [r9+rcx*4]
	vpaddd	ymm2, ymm1, YMMWORD PTR [r8+rcx*4]
	vpmulld	ymm1, ymm3, YMMWORD PTR [r9+rcx*4+32]
	vmovdqu	YMMWORD PTR [r8+rcx*4], ymm2
	vpaddd	ymm2, ymm1, YMMWORD PTR [r8+rcx*4+32]
	; 紧接着顺序展开 +64, +96 两组256位运算

```

Checked against the assembly, all of the earlier anomalies receive a closed-loop explanation:

1. **The baseline is not scalar; the actual width difference is only 2×**: the default `/O2` already performs 128-bit vectorization automatically, combined with 4-way unrolling — it is not a scalar baseline. Therefore the theoretical width dividend of 256-bit over `/O2` is capped at 2×, not 8×. This also directly explains why, in Experiment 03, `/O2` sped `ikj` up by nearly 20× relative to `/Od`.
2. **Memory-access pressure and the unrolling gap make the handwritten version lose to the compiler**: handwritten `ikj_avx2` does no manual loop unrolling, processes only 8 `int` values per iteration, and always performs 2 `loadu` operations (reading `B` and `C`) + 1 `storeu` (writing `C`). By contrast, the compiler-generated AVX2 version handles 32 `int` values per iteration, with a lower share of loop control and tighter instruction scheduling and memory-operand fusion, giving higher throughput when memory ports are the constraint.
3. **Ruling out tail-loop interference**: the measured sizes 512, 1024, and 2048 are all multiples of 8, so the scalar tail executes 0 times and is not the source of the performance gap.
4. **Hitting the memory bandwidth wall at large scale**: at `n=2048`, the three-matrix working set reaches 48MB (16MB per matrix), exceeding this machine's 30MB L3 cache. None of the three versions applies blocking, so computing each row of `C` requires re-scanning the whole of `B`; the bottleneck shifts entirely to memory bandwidth, all three versions' throughput falls back collectively to 8–11 GOPS, and the vector-width differences are almost entirely masked by memory access.



### 5. Prediction Reconciliation

Checking the measurements against the `prediction.md` committed before measuring, item by item:

* `n=512` (predicted 2.0–3.5×, measured 1.20×): the prediction was too high. The error was underestimating the default `/O2`'s ability to achieve 128-bit auto-vectorization with 4-way unrolling via the runtime aliasing check, while also ignoring the memory-port limit of "2 reads, 1 write" per iteration without blocking
* `n=1024` (predicted 1.5–2.5×, measured 1.18×): the prediction was too high. Same reason as above; the 2× width ceiling, combined with a 12MB working set straining L2/L3 bandwidth, further compressed the speedup headroom
* `n=2048` (predicted 1.1–1.6×, measured 1.12×): the prediction hit. The judgment that the 48MB working set exceeds L3 capacity and becomes memory-bandwidth-bound is consistent with the measurements



---

## 6. Summary: Conclusion Boundaries, Unfinished Items, and Next Steps

### 1. Core Conclusions Established by This Round of Experiments

Combining the results of Experiments 01, 02, 03, and 05, on the current hardware and MSVC 19.51 environment:

* **Loop order**: `ikj` changes the access pattern to `B` from cross-row striding to contiguous in-row access, making it 6.85–9.38× faster than `ijk` at `n=64–256`, and also makes it easier for the compiler to generate vectorized code
* **Blocking**: when the working set is smaller than the L2 cache (`n≤256`, three matrices totaling 768KB), plain six-loop blocking brings no speedup; instead, the added loop-control overhead makes it 11%–60% slower, and smaller blocks are slower still
* **SIMD**: under `/O2`, modern compilers already have runtime aliasing checks, auto-vectorization, and loop unrolling; without accompanying loop unrolling, a register-reuse micro-kernel, and cache blocking, mechanically handwriting AVX2 intrinsics not only fails to approach the theoretical width multiplier, but can be slower than the compiler's auto-vectorized result with `/arch:AVX2`



### 2. Honest Boundaries and Experimental Limitations

Strictly speaking, this set of experiments has the following clear limitations and flaws, and the conclusions must not exceed these boundaries:

* **Lack of hardware counter evidence**: all experiments collected only wall-clock time and GOPS; Intel VTune or `perf` was not run to collect actual cache miss counts and memory bandwidth. Therefore the explanations regarding the L2/L3 capacity wall and memory-bandwidth limits are reasonable inferences combining hardware specifications with working-set sizes, not direct counter measurements.
* **Environment-recording flaws and high dispersion in Experiment 05**: during measurement the machine was plugged in, the "High performance" power plan was used, and execution was pinned to a P-core, but a later review found that the Windows power mode overlay had not strictly taken effect as "Best performance", and the laptop's Fn+Q thermal mode was not recorded; at the same time, the `n=2048` sample sets show large dispersion (the `ikj avx2` set reaches 44.7%, with the 5th sample spiking to 2087.508ms while the rest are 1419.866–1564.202ms); although the median suppresses the influence of extreme values, this indicates that significant system or thermal-throttling noise is still present over long runtimes.
* **Code attribution note**: the core computation functions (`fill_inputs`, `matmul_ikj`, `matmul_blocked`, `matmul_ikj_avx2` in `large-matrix.hpp`), the overflow derivation, the correctness tests and fault injection, the pre-measurement predictions, and the assembly analysis were done by me personally; the timing framework `scale-sweep.cpp`, the batch and plotting scripts, and the earlier-organized `blocking.cpp` are auxiliary code generated with AI assistance.



### 3. Unfinished Items and Next Steps

Experiment 04 from the original plan (a size sweep from `n=256→2048`, to verify at what `n` blocking starts to overtake `ikj`) was temporarily shelved during this round's SIMD wrap-up and has not yet been executed. Following the ideas in Chapter 11 of Algorithmica, if I continue digging into matrix multiplication on the CPU side, plain six-loop blocking alone is often not enough; data packing and a register-based micro-kernel are also needed, to keep the repeated read-modify-write of `C` entirely in registers and reduce the share of memory-access instructions in the inner loop.

The CPU fundamentals stage (C0) of this repository wraps up here for now; the next step moves to CUDA SGEMM (the C1 campaign), carrying over the locality, blocking, and vectorization logic verified on the CPU this time, to continue cross-checking it against GPU Shared Memory blocking and `float4` vectorization.
