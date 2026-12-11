---
layout: page
title: About
permalink: /en/about/
lang: en
---

I am Yan Junchen, known online as Lingquan (零醛). A first-year undergraduate in Electronic Information at Southeast University.

I have switched my direction to AI Infra, landing on CUDA + operator optimization. The reason is simple: fast feedback, results that can be publicly verified, and a healthy open-source ecosystem.

Right now I am cutting in along two lines: on the software side, C++ performance engineering; on the hardware side, I have walked the whole digital IC front end (RTL, simulation, synthesis) and FPGA bring-up once.

## What I have done

**C++ matrix multiplication performance analysis and optimization** (since Oct 2026, in progress)

The repository cpp-matmul-performance is public. Days 1–8 are done: correctness verification, timing methodology, loop-order comparison, blocking, and compiler-flag comparison. Changing nothing but the loop order made n = 128 8.45× faster and n = 256 9.38× faster, 5 runs per size, all passed. All 75 blocking runs passed; blocking at 64 was fastest within the blocking group, but n = 128 and 256 still lost to ikj; negative results are recorded as-is, and no cache conclusions are reverse-inferred from timings. Next is SIMD, planned to wrap up before Dec 10.

**1×4 systolic array MAC unit** (completed independently)

Starting from the spec: weight-stationary, unsigned 8-bit inputs, 24-bit accumulation, two register stages aligning the partial sums. Verilog RTL, an independent Python golden model, a self-checking testbench, and Yosys synthesis, run end to end. Synthesis produced 1859 cells and 227 flip-flops, no latches, no combinational loops, no warnings, and the flip-flop count matches the RTL register bit widths bit for bit. The 4 directed cases include full scale; functional simulation all passed. The boundary is stated too: generic synthesis only — no technology mapping, timing analysis, or place-and-route.

**FPGA on-board verification** (completed Nov 14, 2026)

The board is an ALIENTEK Da Vinci Pro, XC7A100T. Vivado synthesis and implementation all passed, timing closed with Setup WNS = +0.049 ns and 0 violating endpoints; the bitstream programmed successfully, and the 4 built-in on-board cases measured 4/4 passed. The downloader got stuck on the way: the Digilent Adept runtime bundled with Vivado is incompatible with Windows 11, and it took layer-by-layer troubleshooting down to the driver level to pin it down.

**RoboMaster 3SE team, electrical control group · gripper subgroup**

The GM6020 is driven independently. The DM4310 was integrated into the team project and ran CAN send/receive, enable + feedback parsing, position closed loop, and an automatic open-close cycle the same day. The PID was tuned on the motor's built-in cascaded PI with single-variable comparisons — baseline, speed cap, position KP, position KI in order — settling on KP = 94, KI = 2, speed cap 4 rad/s.

## What I am working on now

- cpp-matmul wrap-up: the SIMD kernel + a data-flow ledger + a showcase summary
- SRTP: topological photonic crystal thermal radiation control; I am responsible for literature organization, basic computation + data re-checking
- ICM (Interdisciplinary Contest in Modeling): I am responsible for organizing and maintaining the materials library, work library, and skills library, plus workflow design

## This site

Built on Nov 21, 2026. Technical posts only, with one hard standard per post: at least two of code, formulas, data, and principle breakdowns. I only write about what I have actually done; where I have not figured something out, I state the sticking point frankly; numbers I cannot reproduce do not get written.
