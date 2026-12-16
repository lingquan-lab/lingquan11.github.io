---
layout: post
title: "Matrix Multiplication Retrospective (2): From Timing to Diagnosis"
date: 2026-11-24 22:00:00 +0800
categories: Project Records
tags: [C++, 矩阵乘法, 性能优化]
image:
  path: /assets/img/posts/2026-11-24-cpp-matmul-retrospective-2/cover.webp
  alt: "Intel Top-Down (TMAM) pipeline-slot classification tree: Pipeline Slots split into Retiring, Bad Speculation, Frontend Bound, and Backend Bound (image source: Intel TMAM, via community repost)"
lang: en
permalink: /en/2026/11/24/cpp-matmul-retrospective-2/
---

## 1. What part (1) left unfinished

Part (1) left an awkward result behind. In the Day 5 and Day 7 runs, switching from `ijk` to `ikj` made `n=256` run 9.38× faster, yet across `n=64–256` all three blocked variants lost to `ikj` almost across the board (only `blocked_64` at `n=64` came out 2.1% faster). I stopped short of guessing why at the time: wall-clock runtime tells you which version is faster, not whether cache misses went up or down.

What blocked me wasn't the C++ code, but how to investigate next. Once you have a timing anomaly, how do you break it into testable hypotheses? How do you check a metric's definition before trusting it? And how do you design controlled runs that separate correlation from causation instead of staring at timings and guessing? On Day 8 I wrote no new code and worked through CPU performance diagnosis and microarchitectural experiment design from scratch. Below is the order in which the pieces clicked for me: start from the observation, decompose it with a model, audit the metric definitions, design the controlled runs, verify the reasoning on worked examples, and state where the boundaries sit.

---

## 2. Performance model and metric audit

### 2.1 Decomposing runtime first

Wall-clock time lumps everything together. The first step in attribution is splitting it into three measurable quantities:

$$T \approx \frac{I}{IPC \times F}, \qquad CPI = \frac{1}{IPC}$$

where $I$ is the number of dynamically executed architectural instructions, $IPC$ is architectural instructions completed per cycle, $F$ is effective clock frequency, and $T$ approximates CPU execution time.

That equation immediately rules out a common shortcut: faster runtime does not automatically mean better cache reuse or higher $IPC$. Executing fewer dynamic instructions $I$ or running at a higher effective frequency $F$ cuts elapsed time too. Two rules apply whenever you use this equation: all three terms must come from the same target over the same measurement interval, and a value calculated from the model cannot be passed off as an independent wall-clock measurement.

### 2.2 Miss counts vs. miss rates

Miss count and miss rate are the easiest pair to conflate in cache debugging. One is an absolute count; the other is a ratio. Watching a miss rate drop from 5% to 4.5% sounds like progress, yet if total memory accesses grow at the same time, the absolute number of misses can still go up.

Before trusting any hardware counter, I now verify four things first: the denominator (what counts as a total access), the exact hardware event definition, the counting scope (single process, single thread, a specific core, or system-wide), and whether event multiplexing kicked in. Comparing counter ratios without checking those four definitions explains nothing.

### 2.3 Bandwidth, latency, and MLP

On the memory side, checking whether bandwidth is saturated is not enough. Bandwidth saturation and bandwidth contention are two different things: even at 55% average bandwidth utilization, well below the hardware's sustainable ceiling, a workload can still hit burst peaks, local resource contention, request queueing, or higher per-access latency.

Bandwidth utilization and Memory Bound should not be lumped together either. Bandwidth utilization measures how much data the memory bus moves per unit time, whereas Memory Bound counts the share of pipeline slots stalled waiting on memory. When a program issues more overlapping memory accesses, bandwidth utilization can climb while the Memory Bound share drops at the exact same time.

That concurrency is captured by memory-level parallelism (MLP), the number of memory requests in flight at once. Under consistent measurement definitions, Little's Law approximates the queueing relation as $N=\lambda W$ ($N$ is average outstanding requests, $\lambda$ is average completion rate, and $W$ is average request latency). Two caveats matter here: the hardware's maximum supported concurrency is not the MLP a program can actually sustain, since data dependencies cap independent requests; and doubling MLP does not automatically double overall execution speed (see note 07 in the repository for details).

### 2.4 Top-down pipeline slots: check the denominator first

One level deeper inside the core, Top-down analysis accounts for execution in pipeline slots:

$$TotalSlots = Cycles \times SlotsPerCycle$$

Two definitional traps are easy to hit here:

* **Pipeline Slots are not CPU cycles and cannot be called Stall Cycles.** A superscalar core issues across multiple slots per cycle, and slots within the same cycle can fall into different categories. No matter how large a slot count looks, you cannot divide it back into "how many cycles the CPU spent completely stalled."
* **IPC and Retiring Slots count different things, so check every percentage's denominator.** $IPC$ counts architectural instructions, whereas Retiring Slots count retired uops. Converting between them requires $U$, the average number of uops per architectural instruction:

$$RetiringRatio \approx \frac{IPC \times U}{SlotsPerCycle}$$

Before reading Memory Bound or Core Bound percentages in a Top-down report, verify whether the denominator is total pipeline slots or only Backend Bound slots, and check the exact event definitions for that CPU microarchitecture.

### 2.5 SMT and core-side resource contention

One pattern is worth singling out: if LLC miss rate and MLP stay nearly unchanged while $IPC$ drops noticeably, suspicion should move from last-level cache to resources inside the core. SMT sibling threads share execution ports, the ROB, the scheduler, and the front end, whereas separate physical cores still share the LLC, the memory controller, and the package power budget. Even unchanged LLC metrics do not rule out L1/L2, I-Cache, uop cache, TLB, or request-queueing effects; finer-grained checks are covered in note 07 in the repository.

---

## 3. Experiment design and measurement alignment

### 3.1 Controlling interference and decoupling variables

In the Day 5 benchmark in part (1), alternating odd and even runs guarded against run-order drift. Once background load, dynamic frequency scaling, or microarchitectural contention is present, alternating run order alone is not enough; interference has to be isolated explicitly:

* **Guard against thermal throttling and order drift**: warm up thoroughly, randomize or alternate run order, and log effective frequency, temperature, and scheduling metrics alongside runtime so a steady climb in temperature doesn't quietly introduce thermal throttling into an A/B comparison.
* **Separate cache contention from bandwidth contention**: a single slower run against background load cannot tell you which resource is contended. Vary the background program's working-set size to see whether the target's LLC miss rate and runtime track it (a dose response), then remove the large working set and verify that both return to baseline.
* **Pin thread affinity**: when testing SMT and cross-core interference, lock and record thread affinity across four stages: no background load, load on the SMT sibling thread, load on another physical core, and with SMT disabled if needed.

### 3.2 The 2×2 factorial experiment and interaction terms

When memory pressure and compute pressure act at the same time, changing one factor at a time misses how they couple. Separating main effects from coupling takes a 2×2 factorial design. With four conditions A (no pressure), B (memory pressure), C (compute pressure), and D (both pressures), the interaction term on an additive scale is:

$$Interaction = T_D - T_B - T_C + T_A$$

Whether an interaction exists, and how large it looks, depends on the scale chosen beforehand (additive vs. multiplicative independence). Lock in that analysis scale during experiment design, then collect multiple rounds with blocked replication and randomized order. Picking whichever scale flatters the interaction after seeing the data only fools yourself.

### 3.3 `perf` counting scopes and debugging order

`perf` supports five basic counting scopes depending on what you target: a spawned process (`perf stat -- ./prog`), an existing PID (`-p`), a thread ID (`-t`), the whole system (`-a`), or specific CPUs (`-C`), chosen according to thread layout and isolation needs (details in note 07 in the repository).

When counter numbers look off, I follow a fixed four-step check: first verify the counting scope and whether multiplexing occurred; next separate user space from kernel space; then inspect `context-switches`, `cpu-migrations`, and `page-faults`; and only after that examine the program's own code path. In practice, a single timed kernel around 100μs is too short and noisy. Measure inside the process or thread, warm up and batch repetitions, and read `instructions` and `cycles` together in the same event group without multiplexing so counters and timers align to the exact same target and interval.

---

## 4. Worked teaching examples and a three-layer report format

None of the numbers in this section were measured on my machine. The three tables below are worked teaching examples from Day 8 practicing model decomposition, interaction-term arithmetic, and pipeline-slot accounting; I am stating that upfront so nobody cites them as benchmark results.

### 4.1 Decomposing contributions in the runtime model

#### Table 1 Worked calculation of $T \approx I/(IPC \times F)$ (teaching example, not measured)

| Group | Instruction count $I$ | $IPC$ | Frequency $F$ | Derived time |
|---|---:|---:|---:|---:|
| A | 1,000,000 | 2.0 | 4GHz | 125μs |
| B | 800,000 | 2.1 | 4GHz | About 95.238μs |

Moving from A to B cuts derived runtime by about 23.81% and raises throughput by a factor of about 1.3125 (about 31.25%). Breaking the roughly 29.762μs savings into two steps shows where the gain comes from:

1. **Fewer instructions**: dropping $I$ from 1,000,000 to 800,000 at a fixed $IPC=2.0$ lowers time from 125μs to 100μs, saving 25μs (about 84% of the total drop).
2. **Higher IPC**: at $I=800,000$, raising $IPC$ from 2.0 to 2.1 lowers time from 100μs to about 95.238μs, saving about 4.762μs (roughly 4.8μs, or about 16% of the total drop).

That breakdown overturns an easy gut reaction ("24% faster must mean better cache behavior"). In this worked example, cutting dynamic instructions accounts for most of the gain, while the IPC bump is secondary. One boundary still holds: 95.238μs is calculated from the model and cannot be treated as an independent wall-clock measurement.

### 4.2 Interaction arithmetic in a 2×2 factorial design

#### Table 2 2×2 factorial experiment calculation (teaching example, not measured)

| Condition | Meaning | Time |
|---|---|---:|
| A | No pressure | 100μs |
| B | Memory pressure | 110μs |
| C | Compute pressure | 108μs |
| D | Dual pressure | 130μs |

Under the additive model, the interaction term is:

$$Interaction = 130 - 110 - 108 + 100 = 12\text{ }\mu\text{s}$$

Under the multiplicative independence model, the predicted dual-pressure runtime is:

$$T_{D,\text{pred}} = 100 \times 1.10 \times 1.08 = 118.8\text{ }\mu\text{s}$$

The dual-pressure example runtime of 130μs sits 12μs above the additive no-interaction baseline (118μs) and 11.2μs above the multiplicative independence baseline (118.8μs). Combining the two pressures amplifies slowdown superlinearly. Whether you report the interaction as 12μs or 11.2μs depends on the scale chosen before collecting data, which is why Section 3.2 insists on fixing that scale upfront.

### 4.3 Pipeline-slot accounting

#### Table 3 Pipeline Slots calculation (teaching example, not measured, 4 slots/cycle)

| Metric | Baseline | Group C |
|---|---:|---:|
| Cycles | 400,000 | 432,000 |
| Total Slots | 1,600,000 | 1,728,000 |
| Memory Bound Slots | 320,000 | 345,600 |
| Core Bound Slots | 400,000 | 691,200 |

Measured against total slots, the baseline sits at 20% Memory Bound and 25% Core Bound. In Group C, total cycles climb by 8%; Memory Bound stays at 20% (345,600/1,728,000), while Core Bound jumps to 691,200 slots, or 40%. That shift points toward heavier contention for core-internal resources. Even so, per Section 2.4, slots are attribution counts rather than completely stalled cycles, and a rise in Core Bound alone cannot prove whether the bottleneck sits in the ROB or on a particular execution port.

### 4.4 Three-layer conclusion format for future reports

To keep correlations from getting written up as proven single causes, I structure every subsequent performance report in three layers:

1. **Confirmed facts**: directly measured or strictly accounted metric changes, such as instruction count down 20%, IPC up 5%, or Core Bound rising from 25% to 40%.
2. **Supported explanations**: mechanism hypotheses consistent with multiple metrics moving together (for instance, fewer instructions driving most of the speedup, or Group C pointing to core-side resource contention), labeled as supported explanations rather than final proof.
3. **Unknown factors**: variables not yet measured or isolated, such as instruction mix, burst bandwidth peaks, branch misprediction rate, I-Cache hit rate, or power and thermal frequency drops.

The Day 8 material passed a 10-item review checklist (logged in `day08-record.md` in the repository), though I want to be upfront about what that means: the review was a tutoring Q&A on methodology, not an independent `perf` hardware-counter run of my own.

---

## 5. Common pitfalls, scope boundaries, and what comes next

* **Slots are not Stall Cycles, and Core Bound does not pinpoint a hardware unit.** Slots within a single cycle can split across categories. A higher Core Bound share only narrows suspicion to the core; telling the ROB, scheduler, and execution ports apart takes affinity controls and finer-grained hardware events.
* **Unsaturated average bandwidth does not rule out memory bottlenecks, and an MLP shift does not prove causation on its own.** A 55% average bandwidth figure can still hide burst peaks and queueing latency, and a higher MLP can appear as a byproduct of other code changes.
* **In multithreaded runs, `task-clock` cannot be compared directly against wall-clock time.** They match on a single thread, whereas in a multithreaded workload `task-clock` sums CPU time across threads and can easily exceed wall-clock time, so interpret it alongside thread count.
* **Worked-example numbers never go into official result CSVs.** Teaching examples exist to sanity-check the math; real benchmarks and counter logs live in separate archive directories. I plan to keep that same wall in place later when tuning CUDA kernels.
* **Unfinished work and missing records stay blank.** I did not run real `perf` hardware-counter collection on Day 8; that remains to be run on my own machine under the rules in Section 3. Neither the exact calendar date of the Day 8 study session nor the standalone MSVC toolset version is recorded in the repository, so both stay blank here without guesswork or backfilling.
* **Where part (3) picks up.** Part (1) measured how loop order and blocking performed across `n=64–256`; this post sets up the diagnostic rules for moving from wall-clock timings to microarchitecture. Compiler flags (`/O2` vs. `/Od`) and SIMD vectorization come next in "Matrix Multiplication Retrospective (3)," where I wrap up the C++ matrix multiplication repository under this same framework.

---

## 6. References

* **Experiment repository and Day 8 documents**: [github.com/lingquan11/cpp-matmul-performance](https://github.com/lingquan11/cpp-matmul-performance)
  * Core study notes: [`journey/notes/07-cpu-performance-diagnosis.md`](https://github.com/lingquan11/cpp-matmul-performance/blob/archive-2026-11-23/journey/notes/07-cpu-performance-diagnosis.md)
  * Review record and scope boundaries: [`journey/archive/notes/day08-record.md`](https://github.com/lingquan11/cpp-matmul-performance/blob/archive-2026-11-23/journey/archive/notes/day08-record.md)
  * Q&A dialogue log: [`journey/archive/notes/day08-dialogue-record.md`](https://github.com/lingquan11/cpp-matmul-performance/blob/archive-2026-11-23/journey/archive/notes/day08-dialogue-record.md)
  * Methodology study report: [`journey/archive/experiments/reports/day08-performance-analysis.md`](https://github.com/lingquan11/cpp-matmul-performance/blob/archive-2026-11-23/journey/archive/experiments/reports/day08-performance-analysis.md)
  * Completeness check: [`journey/archive/notes/supplements/day08-completeness-check.md`](https://github.com/lingquan11/cpp-matmul-performance/blob/archive-2026-11-23/journey/archive/notes/supplements/day08-completeness-check.md)
