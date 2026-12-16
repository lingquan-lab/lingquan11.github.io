---
layout: post
title: "Matrix Multiplication Retrospective (3): From Measurement Methodology to AVX2 Assembly Analysis"
date: 2026-12-10 11:05:00 +0800
categories: Project Records
tags: [C++, 矩阵乘法, 性能优化]
lang: en
permalink: /en/2026/12/10/cpp-matmul-retrospective-3/
---

Over the past month or so, I have been working on integer matrix multiplication in C++ (repository: `cpp-matmul-performance`), changing one variable at a time: loop order, cache blocking, compiler flags, and finally SIMD vectorization.

Rather than listing optimization tricks, I want to walk through the work in the order it happened: what each step set out to test, how I controlled the variables, what the timings showed, and where the results ran against my intuition. I will also draw a clear line between conclusions the current data supports and ones it cannot.

Every measurement here comes from one machine under one set of conditions, so the numbers do not automatically carry over to other hardware:

* OS and CPU: Windows, Intel Core Ultra 7 255HX
* Cache sizes (measured with Coreinfo64): two L1D configurations, 48KB (12-way) and 32KB (8-way); 64KB L1I across cores; two L2 configurations, 3MB (12-way) and 4MB (16-way); 30MB L3; 64-byte cache lines throughout
* Compiler: Visual Studio 2026 (18.11.1), MSVC 19.51.36260 x64. Because this machine defaults to code page 936, compiling UTF-8 source files requires `/utf-8`; without it, MSVC raises warning C4819 and fails with error C1018

---

## 1. Get the math right first, then measure cleanly

Before comparing speeds, I locked down two things. First, every modified version had to produce the exact same result as the baseline. Second, any timing difference had to come from the change under test, not from measurement noise or the compiler stripping dead work. If either condition fails, the numbers afterward mean nothing.

### 1. Doubling n does not mean 8× the runtime

For a naive triple loop over two `n×n` square matrices, the outer loop `i` walks `n` rows, the middle loop `j` walks `n` columns, and the inner loop `k` runs `n` multiply-adds, giving a leading `n³` term (zeroing `C` is `O(n²)` and does not change the asymptotic order). Doubling the matrix dimension from `n` to `2n` multiplies the arithmetic work by `(2n)³/n³=8`.

That factor of 8 applies only to the multiply-add count, not wall-clock runtime. Actual runtime also depends on the cache hierarchy, compiler optimizations, and OS scheduling, so you have to measure it rather than read it off the complexity formula.

### 2. How I checked correctness

To catch silent wrong-answer bugs during optimization, I split verification into three layers:

* Special matrices: during early 2×2 checks, zero and identity matrices verified that basic accumulation worked
* Checksum: summing all entries of `C` (with positional weights added later for large matrices) catches obvious corruption fast, though two different matrices can collide on the same checksum, so a checksum alone cannot prove correctness
* Element-by-element comparison: after the timer stops, every entry of `C` is checked against an independently computed reference matrix; this check has the final say

When I added automated tests later, I also used fault injection: once every test returned `PASS`, I deliberately broke a core boundary condition (corrupting the block-edge truncation or deleting the SIMD tail loop), checked that the test suite reported `FAIL`, and then reverted the break. That tests the test suite itself so an omitted condition doesn't let broken code pass silently.

### 3. Timing rules

All benchmark comparisons follow the same timing rules to keep measurement noise down:

* Use the monotonic clock `std::chrono::steady_clock` throughout
* Wrap only the zeroing of `C` and the matrix multiplication inside the timed region; keep input initialization, checksums, element-by-element verification, and I/O outside
* Run a warm-up or pilot pass before formal timing; for early small matrices where a single call finishes too quickly, compute a dynamic repetition count from the pilot run so each sample lasts around 100ms before dividing out the per-multiply average, then collect 5 samples per configuration and take the median
* Mark core kernels `NOINLINE` and read `C` after timing finishes (computing the checksum or accumulating into a `sink` output) so the compiler cannot eliminate the work as dead code
* Keep high outliers rather than dropping them (for instance, one `n=128` sample in Experiment 01 spiked noticeably, and the raw value stays in the CSV)

---

## 2. Variable One: Loop Order (`ijk` vs. `ikj`)

### 1. Memory layout and stride math

With the total arithmetic unchanged, how much does runtime move if we only swap the middle and inner loops from `ijk` to `ikj` (hoisting the zeroing of `C` outside the loops so entering `k` doesn't overwrite earlier partial sums)?

Start from the memory layout. C++ stores 2D arrays contiguously by row. In `int B[256][256]`, each `int` takes 4 bytes; if `B[0][0]` sits at address `p`, then `B[i][j]` sits at `p+(i×256+j)×4`, putting adjacent row starts 1024 bytes apart. With a 64-byte cache line on this CPU, each cache line holds 16 consecutive `int` values.

That layout gives the two loop orders very different inner loops:

* In `ijk`, the inner index is `k`. Reading `B[k][j]` jumps by 1024 bytes on every step, so the other 15 integers pulled in with that cache line go unused during the current inner loop
* In `ikj`, `A[i][k]` is hoisted into a local scalar `aik` first, and the inner index is `j`. Reads from `B[k][j]` and updates to `C[i][j]` both step forward by 4 bytes at a time, giving good spatial locality

### 2. Experiment 01 results

Experiment 01 tested `n=64, 128, 256` inside one binary with 5 samples per configuration. Odd-numbered samples ran `ijk` before `ikj`, and even-numbered samples flipped the order so a fixed run sequence couldn't skew the comparison. All 30 records passed element-by-element verification. Median runtimes:

| Size n | ijk median (ms) | ikj median (ms) | ijk÷ikj |
| --- | --- | --- | --- |
| 64 | 0.140724 | 0.020545 | 6.85× |
| 128 | 1.375541 | 0.162732 | 8.45× |
| 256 | 11.333944 | 1.207955 | 9.38× |

Across all three sizes, `ikj` runs 6.85–9.38× faster than `ijk`, and the gap widens as the matrix grows.

### 3. What these timings do not prove

One reminder to myself here: faster wall-clock time for `ikj` cannot by itself prove fewer cache misses. Wall-clock time bundles cache hit rates together with hardware prefetching and compiler optimizations (unit-stride loops are much easier for a compiler to auto-vectorize). Without hardware performance counters, better cache locality remains a theoretically consistent explanation rather than direct empirical proof.

---

## 3. Variable Two: Blocking, and a Detour Through Compiler Flags

### 1. Implementing six-loop blocking

Because `ikj` streams contiguously within rows, the natural follow-up question was whether adding six-loop cache blocking on top of `ikj` (outer loops tiled over `ii, jj, kk`, keeping `ikj` order inside each tile) could speed things up further by shrinking the active working set for better temporal locality.

When `n` is not divisible by the block size `b`, all three dimensions must clamp their upper bounds with `min(start+b, n)`. At `n=70, b=32`, block starts sit at 0, 32, and 64, so the final tile covers valid indices 64 through 69 with an upper bound of 70. Early versions of my code backed the matrices with fixed `256×256` static arrays; if you forget the `min` clamp there, index 70 stays within the allocated array and won't crash, yet the loop is already reading and writing memory outside the valid `70×70` matrix. No crash does not mean memory access is safe, so non-divisible sizes have to be covered by boundary tests and sentinel checks.

### 2. Experiment 02: Blocking is slower at small sizes

At `n=64, 128, 256`, I compared `ijk`, `ikj`, and blocked variants with `b=16, 32, 64` within each round, rotating which kernel ran first from round to round. All 75 logged runs passed element-by-element verification, and the `n=70, b=32` boundary test passed separately. Median runtime changes relative to `ikj` (positive means slower):

| Size n | ikj median (ms) | b=16 vs. ikj | b=32 vs. ikj | b=64 vs. ikj |
| --- | --- | --- | --- | --- |
| 64 | 0.021578 | +41.4% | +15.7% | -2.1% |
| 128 | 0.150144 | +54.3% | +29.4% | +11.0% |
| 256 | 1.154853 | +59.6% | +36.2% | +14.0% |

The numbers went the opposite way from what I expected. Aside from `n=64, b=64`, which collapses into a single tile and ties `ikj` (their sample ranges overlap), every blocked configuration ran slower than `ikj`, and smaller tiles ran slower still.

### 3. Experiment 03: Checking whether compiler flags were interfering

My first suspicion was compiler optimization settings. Experiment 03 compiled the exact same `blocking.cpp` twice, once with MSVC `/O2` (optimizations enabled) and once with `/Od` (optimizations disabled), then ran 4 rounds in `O2→Od→Od→O2` order for 300 total samples, all passing verification. Here are the `n=256` medians (in ms):

| Algorithm | Round 1 /O2 | Round 2 /Od | Round 3 /Od | Round 4 /O2 |
| --- | --- | --- | --- | --- |
| ijk | 11.605525 | 30.871325 | 31.627375 | 13.034925 |
| ikj | 1.311551 | 24.826940 | 22.779040 | 1.326341 |
| blocked_64 | 1.480290 | 25.243020 | 22.457640 | 1.492861 |

That table settled one question and opened a new one:

1. **Under `/O2`, blocking still trails `ikj`, so Experiment 02 holds up.** A quick working-set calculation explains why: at `n=256`, one `int` matrix takes `256×256×4B=256KB`, so all three matrices together take 768KB. The Ultra 7 255HX on this machine has 3–4MB of L2 and 30MB of L3. Because the whole 768KB working set already fits inside L2 without capacity misses, tiling buys no extra cache reuse; it only adds three outer loops of control overhead and chops the inner loop into short trips, hurting smaller tiles the most.

2. **New question**: switching from `/O2` to `/Od` slows `ijk` down by only about 2.5–2.7× (roughly 12ms to 31ms), whereas `ikj` slows down by 17–19× (roughly 1.3ms to 22.8–24.8ms), shrinking the gap between `ijk` and `ikj` from nearly 9× to about 1.3×. Clearly `/O2` transforms `ikj` far more aggressively than `ijk`. I couldn't guess what it was doing under the hood; that had to wait until I inspected the vectorization report and assembly.

---

## 4. Scaling Up to n=2048: Preventing Overflow First

Because `n=256` fits comfortably inside L2 and L3, hitting the cache capacity wall and testing SIMD properly meant scaling up to `n≤2048` and replacing fixed 2D static arrays with flat 1D row-major `std::vector<int>` buffers indexed as `i*n+j` (`large-matrix.hpp`).

Before benchmarking large matrices, I needed two things in place: a proof that 32-bit signed integers wouldn't overflow at `n=2048`, and clean diagnostic rules for reading the results afterward.

### 1. Checking whether n=2048 overflows

My earlier input initializer `A[i][j]=i+j+1` overflows 32-bit signed `int` at `n=2048`, so I rewrote `fill_inputs` as:

```cpp
a_row[j] = (i * 3 + j * 5) % 9 - 4;
b_row[j] = (i * 7 + j * 2 + 1) % 9 - 4;

```

I checked in four steps that neither the final output nor any intermediate value can overflow:

1. Entry range: for non-negative integers `i,j∈[0,n-1]`, modulo 9 produces `[0,8]`, so subtracting 4 bounds every entry of `A` and `B` within `[-4,4]`.
2. Single-product bound: since `|A[i·n+k]|≤4` and `|B[k·n+j]|≤4`, each product has magnitude at most `4×4=16`.
3. Final sum and partial-sum bound: at `n=2048`, each entry of `C` sums 2048 terms. By the triangle inequality, any prefix sum of `m` terms (`1≤m≤2048`) satisfies `|∑A_ik·B_kj|≤∑|A_ik·B_kj|≤16m≤16×2048=32768`, so neither the final entry nor any partial sum along the way can overflow.
4. Initializer intermediate bound: at `n=2048` (`i,j≤2047`), the largest pre-modulo values are `2047×3+2047×5=16376` and `2047×7+2047×2+1=18424`, both nowhere near the 32-bit signed `int` ceiling `2147483647`.

Once the flat-buffer `matmul_ikj` and `matmul_blocked` kernels were written, correctness tests covered `n=1`, non-divisible `n=1000, b=64`, and block-larger-than-matrix `n=64, b=100`, backed by fault injection on the tile boundary clamp.

### 2. Pinning down the diagnostic concepts first

Before starting the SIMD benchmarks, I reviewed CPU microarchitectural diagnosis models to keep four common traps straight:

* In the runtime identity `T≈I/(IPC×F)` (with `CPI=1/IPC`), dynamic instruction count `I`, instructions per cycle `IPC`, and effective frequency `F` must come from the same target and measurement interval, and model-derived times cannot substitute for measured wall-clock runtime
* LLC miss rate is a ratio whereas miss count is an absolute count; a lower miss rate does not guarantee fewer total misses unless total access volume is checked alongside it
* Bandwidth saturation and bandwidth contention are distinct; rising bandwidth utilization and a falling Memory Bound share can happen together, and achievable memory-level parallelism (MLP) is capped by data dependencies rather than the hardware ceiling
* Top-down Pipeline Slots (`TotalSlots=Cycles×SlotsPerCycle`) are not CPU cycles and cannot be read as "cycles spent completely stalled"; SMT sibling threads contend for the front end, ROB, and execution ports on the same core, while separate physical cores still share the LLC and memory controller

Keeping these rules straight serves one practical purpose: knowing upfront what wall-clock timings alone can and cannot prove before breaking down the SIMD results next.

---

## 5. Variable Three: SIMD, and Looking in the Assembly for Answers

Experiment 05 set out to answer two questions: what `/O2` had actually done to `ikj` back in Section 3, and how much speedup handwritten 8-wide 32-bit integer AVX2 intrinsics would deliver.

### 1. Handwritten AVX2

One 256-bit `__m256i` register holds eight 32-bit `int` lanes. In `matmul_ikj_avx2`, the `k` loop broadcasts `A[i][k]` across all 8 lanes via `_mm256_set1_epi32`, while the inner `j` loop advances by 8 elements per step: unaligned loads of `C` and `B`, 32-bit integer low-half multiply, vector addition into `c_vec`, and unaligned store back to `C`. Any remaining elements fewer than 8 fall through to a scalar tail loop:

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

I tested four representative matrix sizes for correctness: `n=5` (tail loop only, never entering the vector body), `n=39` (7 tail elements), `n=64` (exact multiple of 8, no tail), and `n=1001` (large matrix with 1 tail element). I ran fault injection here too: deleting the tail loop made `n=1001` report `FAIL` immediately, and restoring it brought CI back to green.

### 2. Locking in predictions before measuring

So I wouldn't rationalize the numbers after seeing them, I committed `prediction.md` before running the benchmarks, recording my predicted speedups for handwritten `ikj_avx2` over default `/O2` `ikj` and why:

* `n=512`: predicted 2.0–3.5× faster. One matrix is 1MB, so the working set stays mostly in cache and leans compute-bound. I assumed default `/O2` would top out at 128-bit SSE2 (4-wide), or fall back conservatively over pointer-aliasing uncertainty, whereas handwritten AVX2 would run 256-bit 8-wide throughout
* `n=1024`: predicted 1.5–2.5× faster. Three matrices take 12MB and start stressing L2/L3 bandwidth, so memory stalls take a larger share of runtime and eat into the vector compute gain
* `n=2048`: predicted 1.1–1.6× faster. Three matrices take 48MB, exceeding the 30MB L3 cache. Without blocking, every row of `C` re-streams 16MB of `B` from DRAM, shifting the bottleneck to main-memory bandwidth and compressing any SIMD speedup

### 3. Experiment 05 results

Benchmark setup: pinned to P-core logical processor 0 (affinity mask 1), isolated in a fresh process per configuration, 1 warm-up run, and median of 5 timed runs. Integer throughput is reported as `GOPS=2·n³/median time` (GOPS rather than GFLOPS since the data type is `int`). Comparing `ikj(/O2)`, `ikj(/O2 /arch:AVX2)`, and handwritten `ikj_avx2(/O2 /arch:AVX2)`:

| Size n | ikj(/O2) GOPS (ms) | ikj(/O2 /arch:AVX2) GOPS (ms) | ikj_avx2(/O2 /arch:AVX2) GOPS (ms) | Handwritten ÷ /O2 |
| --- | --- | --- | --- | --- |
| 512 | 27.953(9.603) | 42.861(6.263) | 33.454(8.024) | 1.20× |
| 1024 | 20.763(103.430) | 26.281(81.711) | 24.488(87.695) | 1.18× |
| 2048 | 8.138(2110.949) | 11.490(1495.190) | 9.108(1886.271) | 1.12× |

Two things jump out from the table:

1. Handwritten 8-wide AVX2 beats default `/O2` by only 1.12–1.20×, nowhere near 8×, and well below my predicted ranges at both `n=512` and `n=1024`.
2. At all three sizes, handwritten `ikj_avx2` runs slower than `ikj(/O2 /arch:AVX2)` auto-vectorized by the compiler, trailing by about 9.4 GOPS at `n=512`.

### 4. Checking the vectorization report and assembly

C++ source alone cannot explain those numbers, so I pulled MSVC's `/Qvec-report` log and the emitted `.asm` listings.

With or without `/arch:AVX2`, MSVC emits diagnostic `C5001` ("loop vectorized" in the Chinese compiler locale) on line 32 of `large-matrix.hpp`, the inner `j` loop of `matmul_ikj`:

```text
large-matrix.hpp(32) : info C5001: 循环已向量化

```

Next, compare the inner loop label `$LL10@matmul_ikj` across the two `.asm` files.

In `large-matrix-o2.asm` (default `/O2`), MSVC emits a runtime pointer-overlap check confirming `c_row` and `b_row` do not alias; when that check passes, execution enters a 128-bit SSE (4-wide), 4-way unrolled main loop that advances `add eax, 16` (16 `int`s per iteration), followed in sequence by three more unrolled 128-bit blocks at byte offsets `+16`, `+32`, and `+48`:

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

In `large-matrix-avx2.asm` (`/O2 /arch:AVX2`), MSVC emits a 256-bit AVX2 (8-wide), 4-way unrolled main loop advancing `add eax, 32` (32 `int`s per iteration), folds the loads directly into the memory operands of `vpmulld` and `vpaddd`, and follows immediately with two more unrolled 256-bit blocks at byte offsets `+64` and `+96`:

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

Once the assembly is on the table, every odd result from earlier lines up:

1. **The `/O2` baseline was never scalar, so the vector-width step is 2×, not 8×.** Default `/O2` was already auto-vectorizing at 128 bits with 4-way unrolling. Moving to 256-bit registers doubles vector width at most (2×, not 8×). That also explains why `/O2` beat `/Od` on `ikj` by nearly 20× back in Experiment 03.
2. **Handwritten intrinsics lost to the compiler on unrolling and load/store pressure.** My `ikj_avx2` loop wasn't unrolled: each iteration handles only 8 `int`s while issuing 2 unaligned loads (`B` and `C`) plus 1 unaligned store (`C`). MSVC's `/arch:AVX2` loop processes 32 `int`s per trip with lower loop overhead, tighter instruction scheduling, and fused memory operands, so it sustains higher throughput when load/store ports are the bottleneck.
3. **The scalar tail played no role.** Sizes 512, 1024, and 2048 are all multiples of 8, so the scalar tail ran 0 times.
4. **At `n=2048`, all three kernels hit the DRAM bandwidth wall.** Three `2048×2048` matrices occupy 48MB (16MB each), spilling past the 30MB L3 cache. Because none of the three versions tiles the loops, computing every row of `C` re-scans all of `B`, shifting the bottleneck to memory bandwidth. All three versions drop together to 8–11 GOPS, and memory stalls mask most of the vector-width difference.

### 5. Checking my predictions against the data

Comparing the measured ratios against `prediction.md` item by item:

* `n=512` (predicted 2.0–3.5×, measured 1.20×): overestimated. I underestimated default `/O2`'s ability to emit 4-way unrolled 128-bit SSE via runtime alias checks, and I overlooked how heavily the unblocked "2 loads + 1 store per iteration" pattern pressures memory ports
* `n=1024` (predicted 1.5–2.5×, measured 1.18×): overestimated for the same reason. That 2× width ceiling, combined with a 12MB working set straining L2/L3 bandwidth, squeezed the remaining headroom further
* `n=2048` (predicted 1.1–1.6×, measured 1.12×): within range. The 48MB working set spilling past L3 into memory-bandwidth limits matched what happened in measurement

---

## 6. Wrap-Up: Conclusions, Limitations, and Next Steps

### 1. What these experiments establish

Taken together across Experiments 01, 02, 03, and 05 on this CPU and MSVC 19.51:

* **Loop order**: `ikj` turns cross-row strides through `B` into contiguous row scans, running 6.85–9.38× faster than `ijk` at `n=64–256` and giving the compiler an inner loop it can readily auto-vectorize
* **Blocking**: when the working set already fits inside L2 (`n≤256`, 768KB across three matrices), plain six-loop tiling brings no speedup; added loop-control overhead slows it down by 11%–60%, and smaller tiles lose more
* **SIMD**: under `/O2`, modern compilers already emit runtime alias checks, auto-vectorization, and loop unrolling. Writing raw AVX2 intrinsics without loop unrolling, a register-reuse micro-kernel, and cache blocking stays far below the nominal lane multiplier and ran slower here than compiler auto-vectorization under `/O2 /arch:AVX2`

### 2. Limitations, stated plainly

These runs have real gaps, and none of the conclusions above should be stretched past them:

* **No hardware performance counters.** Every experiment recorded only wall-clock time and GOPS; I did not run Intel VTune or `perf` to measure actual cache misses or memory bandwidth. Explanations involving the L2/L3 capacity wall and DRAM bandwidth limits are inferences from cache sizes and working-set math, not direct counter readings.
* **Incomplete power/thermal logging and high variance at `n=2048` in Experiment 05.** The laptop was plugged in on the "High performance" power plan and pinned to a P-core, yet a later audit showed the Windows power-mode overlay hadn't strictly locked to "Best performance," and I didn't log the laptop's `Fn+Q` thermal profile. At `n=2048`, sample spread was wide (`ikj avx2` hit 44.7% spread: its 5th sample spiked to 2087.508ms while the other four landed between 1419.866 and 1564.202ms). Taking the median blunts that spike, though multi-second runs clearly still picked up OS or thermal-throttling noise.
* **Code authorship.** I wrote the core kernels (`fill_inputs`, `matmul_ikj`, `matmul_blocked`, and `matmul_ikj_avx2` in `large-matrix.hpp`), the overflow proof, the correctness tests and fault injection, the pre-benchmark predictions, and the assembly analysis myself. The timing harness `scale-sweep.cpp`, the batch and plotting scripts, and the earlier `blocking.cpp` driver were generated with AI assistance.

### 3. Unfinished work and next steps

I shelved the planned Experiment 04 (a size sweep from `n=256` to `2048` to find where blocking starts beating `ikj`) while wrapping up SIMD, so it still hasn't been run. Following Chapter 11 of Algorithmica, pushing CPU matrix multiplication further would take more than plain six-loop tiling anyway: you need data packing plus a register-blocked micro-kernel that keeps `C` accumulators in registers instead of repeatedly loading and storing `C` on every inner-loop trip.

That wraps up the CPU fundamentals stage (C0) of this repository. Next up is CUDA SGEMM (stage C1), where I will test the same locality, blocking, and vectorization ideas against GPU Shared Memory blocking and `float4` vectorization.
