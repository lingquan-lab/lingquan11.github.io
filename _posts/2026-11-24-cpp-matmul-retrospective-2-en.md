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

## 1. Problem and Background: From Timing Phenomena to an Attribution Gap

Continuing from "Matrix Multiplication Retrospective (1)": in the Day 5 and Day 7 measurements, merely changing the loop order (`ijk` to `ikj`) made the 256-order case 9.38× faster, but at orders 64–256 the three blocking variants were almost uniformly slower than `ikj` (only `blocked_64` at order 64 was 2.1% faster). At the time I held to one explanatory boundary — total elapsed time can only rank speed, it cannot prove whether cache misses increased or decreased.

Once you have a set of performance phenomena, the truly hard part is the next step: how to break a phenomenon down into testable hypotheses, how to audit the definitions of the metrics, and how to design controlled experiments that separate "correlation" from "causation" instead of attributing causes by staring at timings and going by feel. On Day 8 I stopped and wrote no new code, and instead worked through this whole approach to CPU performance diagnosis and microarchitecture experiment methodology. This post follows the analysis logic itself: **phenomenon → model → metric audit → experiment design → worked calculations → technical boundaries**.

---

## 2. Performance Model and Metric Audit

### 2.1 The Basic Performance Decomposition

Wall-clock time is a mixed result; the first step of attribution is to decompose it into three observable quantities:

$$T \approx \frac{I}{IPC \times F}, \qquad CPI = \frac{1}{IPC}$$

where $I$ is the number of dynamically executed architectural instructions, $IPC$ is the number of architectural instructions completed per cycle, $F$ is the effective frequency, and $T$ is an approximation of the CPU execution time.

This formula directly rules out one line of attribution logic: a drop in elapsed time does not necessarily mean cache reuse or microarchitectural execution efficiency improved ($IPC$ rose); it could also be that the dynamic instruction count $I$ fell, or the frequency $F$ rose. Using the formula requires the same target and the same measurement interval as premises, and model-derived values must not be passed off as independent wall-clock measurements.

### 2.2 Auditing Miss Counts, Miss Rates, and Counting Scope

The easiest things to conflate in cache investigation are miss counts and miss rates:
* **A miss count is an absolute quantity; a miss rate is a relative proportion**. A falling miss rate (say from 5% to 4.5%) does not guarantee that the total number of misses falls — if the total number of accesses grows at the same time, the absolute number of misses can absolutely rise.
* **Audit the definition of any counter metric before using it**. Check at least four things: the total number of accesses (what the denominator is), the hardware event definition, the counting scope (single process, single thread, a designated core, or the whole system), and whether event multiplexing was triggered. Comparing numbers without checking their definitions produces ratios with no explanatory power.

### 2.3 Bandwidth, Latency, and MLP

Memory-side attribution cannot just look at "whether bandwidth is saturated". Bandwidth saturation and bandwidth contention are not the same thing: even if average memory bandwidth utilization is below the hardware's sustainable ceiling (say only 55%), there can still be burst peaks, local resource contention, request queueing, or increased per-access latency.

Another common misconception is to merge bandwidth utilization and Memory Bound into a single dimension. Memory bandwidth utilization measures the throughput dimension of the bus moving data, while Memory Bound is a classification of pipeline slots limited by memory-related factors. When concurrent access capability improves, it is entirely possible to see "memory bandwidth utilization up + Memory Bound share down" at the same time.

Concurrency is described by MLP, the parallelism of memory requests simultaneously in flight. With consistent measurement definitions, the queueing relation can be approximated as $N=\lambda W$ ($N$ the average number of outstanding requests, $\lambda$ the average completion rate, $W$ the average request latency). There are two boundaries here: the maximum concurrency the hardware supports is not equal to the MLP a program can actually issue (data dependencies cap the number of independent requests), and doubling MLP does not mean overall execution speed doubles proportionally (see main-line note 07 in the repository for details).

### 2.4 Top-Down Pipeline Slots and the Denominator Question

Going one level deeper into the CPU core, Top-down analysis keeps accounts in pipeline slots:

$$TotalSlots = Cycles \times SlotsPerCycle$$

When diagnosing bottlenecks with this system, there are two definition traps that are very easy to fall into:
* **Pipeline Slots are not CPU cycles and cannot be directly called Stall Cycles**. A superscalar processor has multiple issue slots within the same cycle, and different slots in the same cycle can belong to different categories, so the total slot count cannot be converted back into "how many cycles the CPU was completely stalled".
* **IPC and Retiring Slots use different counting definitions, so percentages must be checked against their denominators**. $IPC$ counts architectural instructions, while Retiring Slots count retired uops; converting between them requires the average number of uops per architectural instruction, $U$:

$$RetiringRatio \approx \frac{IPC \times U}{SlotsPerCycle}$$

When looking at the Memory Bound or Core Bound percentages in a Top-down report, first confirm whether the denominator is total slots or the interior of Backend Bound, and check the event definitions for the specific CPU microarchitecture.

### 2.5 SMT and Core-Side Resource Contention

If the LLC miss rate and MLP are basically unchanged but $IPC$ drops noticeably, suspicion should shift from the last-level cache to the core interior: SMT sibling threads share execution ports, the ROB, the scheduler, and the front end, while different physical cores still share the LLC, the memory controller, and the package power budget. Note that unchanged LLC metrics do not rule out effects from L1/L2, the I-Cache, the uop cache, the TLB, and request queueing; finer-grained comparisons are in main-line note 07 in the repository.

---

## 3. Experiment Design and Measurement Alignment

### 3.1 Interference Control and Variable Decoupling

In the Day 5 experiment in "Retrospective (1)", I used odd/even alternation to guard against run-order bias. But if background load, dynamic frequency scaling, or microarchitectural contention is present, alternating order alone is not enough; a controlled experiment must explicitly isolate interference:
* **Guard against thermal throttling and order drift**: warm up thoroughly, randomize or alternate the test order, and record effective frequency, temperature, and scheduling metrics at the same time, so that monotonically rising temperature does not smuggle thermal throttling into the A/B comparison.
* **Decouple cache contention from bandwidth contention**: a single comparison run coming out slower cannot be characterized directly; you need to vary the background program's working-set size and observe whether the target program's LLC miss rate and elapsed time change with it (a dose response), and then remove the large working set to verify that performance reversibly falls back.
* **Affinity controls**: when investigating SMT and cross-core interference, fix and record thread affinity, and run graded comparisons: no background load → SMT sibling thread → another physical core → SMT disabled if necessary.

### 3.2 The 2×2 Factorial Experiment and the Interaction Term

When memory pressure and compute pressure exist at the same time, single-factor comparisons cannot reveal their coupling effect; a 2×2 factorial experiment is needed to split the main effects from the interaction term. Let the four conditions be A (no pressure), B (memory pressure), C (compute pressure), and D (dual pressure); the interaction term on the additive scale is defined as:

$$Interaction = T_D - T_B - T_C + T_A$$

Whether an interaction exists, and how large it is, depends on the analysis scale chosen in advance (an additive model or a multiplicative independence model). At the experiment-design stage you must specify the analysis scale first, then collect multiple rounds of samples with blocked repetitions and randomized order — not run the data first and then pick whichever model flatters the interaction.

### 3.3 `perf` Counting Scopes and Investigation Discipline

`perf` has five basic counting-scope forms by statistical object — process (`perf stat -- ./prog`), PID (`-p`), TID (`-t`), whole system (`-a`), and designated CPU (`-C`) — chosen by target thread and isolation needs (details in main-line note 07 in the repository).

Once a counter result looks anomalous, investigate in this four-step order: first check the counting scope and whether multiplexing occurred → split user mode from kernel mode → check `context-switches`, `cpu-migrations`, and `page-faults` → only then look at the program's own execution path. In concrete measurement practice, a single core interval at the 100μs level is too short and too noisy; use in-process or in-thread measurement, warm-up plus batched repetition, and read `instructions` and `cycles` simultaneously within the same event group while avoiding multiplexing, so that the counters and the timing are strictly aligned to the same object and the same interval.

---

## 4. Worked Teaching Examples and the Three-Layer Conclusion Format

This section contains no measurements from my own machine; the three tables below are all worked teaching examples from the Day 8 study process, used to demonstrate model decomposition, interaction-term calculation, and how to read slot accounting — **all are teaching examples, not measurements**.

### 4.1 Performance Model Calculation and Contribution Decomposition

#### Table 1 Worked calculation of $T \approx I/(IPC \times F)$ (teaching example, not measured)

| Group | Instruction count $I$ | $IPC$ | Frequency $F$ | Derived time |
|---|---:|---:|---:|---:|
| A | 1,000,000 | 2.0 | 4GHz | 125μs |
| B | 800,000 | 2.1 | 4GHz | About 95.238μs |

From A to B, the derived elapsed time drops by about 23.81%, and the throughput performance ratio is about 1.3125 (an improvement of about 31.25%). Splitting the total reduction of about 29.762μs into two steps shows where the contributions come from:
1. **Contribution of the reduced instruction count**: $I$ drops from 1,000,000 to 800,000, holding $IPC=2.0$ constant, and the time drops from 125μs to 100μs — a reduction of 25μs, about 84% of the total reduction.
2. **Contribution of the microarchitecture/memory improvement**: at $I=800,000$, $IPC$ rises from 2.0 to 2.1, and the time drops from 100μs to about 95.238μs — a reduction of about 4.762μs (about 4.8μs), about 16% of the total reduction.

The decomposition directly refutes the intuitive judgment that "the 24% speedup was mainly because the cache got better": in this worked example, the reduced instruction count is the main source of the gain, and the IPC improvement is only secondary. At the same time, restating the definitional boundary — the 95.238μs above is a model-derived value and must not be passed off as an independent wall-clock measurement.

### 4.2 2×2 Factorial Experiment Interaction Calculation

#### Table 2 2×2 factorial experiment calculation (teaching example, not measured)

| Condition | Meaning | Time |
|---|---|---:|
| A | No pressure | 100μs |
| B | Memory pressure | 110μs |
| C | Compute pressure | 108μs |
| D | Dual pressure | 130μs |

Computing the interaction term under the additive model:

$$Interaction = 130 - 110 - 108 + 100 = 12\text{ }\mu\text{s}$$

Predicting the dual-pressure time under the multiplicative independence model:

$$T_{D,\text{pred}} = 100 \times 1.10 \times 1.08 = 118.8\text{ }\mu\text{s}$$

The dual-pressure example measurement is 130μs, which is 12μs above the additive no-interaction expectation (118μs) and 11.2μs above the multiplicative independence expectation (118.8μs), indicating that the two pressures combined produced a superlinear amplification effect; whether the interaction is reported as 12μs or 11.2μs depends on the analysis scale specified before the experiment.

### 4.3 Pipeline Slots Calculation

#### Table 3 Pipeline Slots calculation (teaching example, not measured, 4 slots/cycle)

| Metric | Baseline | Group C |
|---|---:|---:|
| Cycles | 400,000 | 432,000 |
| Total Slots | 1,600,000 | 1,728,000 |
| Memory Bound Slots | 320,000 | 345,600 |
| Core Bound Slots | 400,000 | 691,200 |

Computing shares against total slots: in the baseline group, Memory Bound is 20% and Core Bound is 25%; in group C, after total cycles rise by 8%, the Memory Bound share stays at 20% (345,600/1,728,000), while Core Bound slots jump to 691,200 and its share rises to 40%. This pattern supports the explanation of "intensified core-side resource contention", but per the definitions in Section 2.4, slots are only attribution counts — they cannot be converted back into a number of completely stalled cycles, and a rise in Core Bound alone cannot directly establish that the bottleneck is the ROB or some particular execution port.

### 4.4 The Three-Layer Conclusion Format for Technical Reports

To prevent correlations from being written up as unique causes, all subsequent performance analysis reports follow a uniform three-layer structure:
1. **Confirmed facts**: metric changes directly observed or strictly accounted for (e.g., instruction count down 20%, IPC up 5%, Core Bound share rising from 25% to 40%).
2. **Supported explanations**: mechanism inferences consistent with the direction of multiple metric groups (e.g., the reduced instruction count is the main source of the gain; group C better fits core-side resource contention), explicitly labeled as "supported explanations" rather than final verdicts.
3. **Unknown factors**: variables not yet collected or isolated (e.g., the exact instruction-type composition, instantaneous bandwidth peaks, branch misprediction rate, I-Cache hit rate, power and dynamic frequency reduction, etc.).

Today's material passed the comprehensive assessment (the 10-item acceptance checklist is in the repository's `day08-record.md`), but it must be stated honestly: that assessment came from tutoring Q&A, and does not mean I have independently completed a real `perf` hardware-counter collection.

---

## 5. Common Misconceptions, Technical Boundaries, and the Link to the Next Post

* **Slots cannot be treated as Stall Cycles, and Core Bound cannot directly indict a microarchitectural component**: slots within the same cycle can be split among categories; a rise in Core Bound only narrows the scope to the core side, and whether it is specifically the ROB, the scheduler, or the execution ports must be verified further with affinity controls and finer-grained hardware events.
* **Average bandwidth not being saturated does not rule out a memory bottleneck, and an MLP change does not automatically prove causation**: a 55% average bandwidth utilization can hide burst peaks and queueing latency; an MLP rise may also just be a side effect of other changes, and one cannot jump straight to a causal conclusion.
* **`task-clock` in multithreaded programs cannot be directly compared with wall-clock**: in a single-threaded task, `task-clock` can be compared directly with wall-clock time; in a multithreaded program, `task-clock` is the sum of each thread's CPU time and can absolutely exceed wall-clock, so it must be interpreted together with the thread count.
* **Example numbers never enter the official results CSV**: teaching calculations are for validating the reasoning framework; real benchmark and counter data go into a separate archive directory, physically isolated from the examples. This boundary will apply equally to CUDA operator performance tuning later on.
* **Undone items and record gaps are left blank honestly**: real `perf` hardware-counter collection was not done today; it is left for later, to be run properly on my own machine following the measurement discipline of Section 3. Neither the specific study date of Day 8 nor the standalone MSVC toolset version number is recorded in the repository, so they remain missing here — not backfilled, not guessed.
* **Link to the next post**: "Matrix Multiplication Retrospective (1)" answered who is faster, loop order or blocking, at orders 64–256; this post supplies the analytical ruler for going from timing to microarchitectural diagnosis. As for the compiler-option comparison (`/O2` vs. `/Od`) and SIMD vectorization, those are left to "Matrix Multiplication Retrospective (3)", to be taken apart under the same framework when the C++ matrix multiplication repository is wrapped up.

---

## 6. References

* **Experiment repository and Day 8 documents**: [github.com/lingquan11/cpp-matmul-performance](https://github.com/lingquan11/cpp-matmul-performance)
  * Main-line study notes: [`journey/notes/07-cpu-performance-diagnosis.md`](https://github.com/lingquan11/cpp-matmul-performance/blob/archive-2026-11-23/journey/notes/07-cpu-performance-diagnosis.md)
  * Acceptance record and boundaries: [`journey/archive/notes/day08-record.md`](https://github.com/lingquan11/cpp-matmul-performance/blob/archive-2026-11-23/journey/archive/notes/day08-record.md)
  * Visible conversation record: [`journey/archive/notes/day08-dialogue-record.md`](https://github.com/lingquan11/cpp-matmul-performance/blob/archive-2026-11-23/journey/archive/notes/day08-dialogue-record.md)
  * Method study report: [`journey/archive/experiments/reports/day08-performance-analysis.md`](https://github.com/lingquan11/cpp-matmul-performance/blob/archive-2026-11-23/journey/archive/experiments/reports/day08-performance-analysis.md)
  * Material completeness check: [`journey/archive/notes/supplements/day08-completeness-check.md`](https://github.com/lingquan11/cpp-matmul-performance/blob/archive-2026-11-23/journey/archive/notes/supplements/day08-completeness-check.md)
