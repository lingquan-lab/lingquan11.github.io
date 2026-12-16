---
layout: post
title: "Two Months into the Semester: A 1×4 Systolic Array Multiply-Accumulate Unit"
date: 2026-11-08 20:00:00 +0800
categories: Project Records
tags: [数字IC, 脉动阵列]
image:
  path: /assets/img/posts/2026-11-08-systolic-mac-1x4/cover.webp
  alt: "Vivado behavioral simulation waveform: after a button press triggers execution, done goes high and result_y outputs 70"
lang: en
permalink: /en/2026/11/08/systolic-mac-1x4/
---

Two months into the semester, jotting down a quick note.

Today I put together a small project: a 1×4 systolic array multiply-accumulate (MAC) unit. The design follows the classic textbook systolic array introduced by H. T. Kung in 1978, which remains the core architecture behind TPUs and NPUs. I built a minimal educational-scale version from scratch, working through the implementation with Claude Code.

I walked through the full digital IC front-end flow locally using open-source tools: defining the spec, writing Verilog RTL, building a Python golden model to check outputs against, writing a self-checking testbench, and synthesizing down to a gate-level netlist (stopping there without backend physical design). Functional simulation passed all 4 test cases, and synthesis produced 1859 cells and 227 flip-flops.

The code and documentation are now up on GitHub. It's still a long way from a real chip, so I'm starting with the smallest piece I can get running end to end, trying to put Jeff Dean's inspiring words into practice:

> Jeff Dean: I can understand this anxiety. The world is changing fast, and in the face of a rapidly changing future, planning is indeed hard.
>
> My advice is to learn as much as you can about the new technologies that are emerging, or are about to emerge, and learn to use them for the things you are most passionate about.

Project repository: [systolic-mac-1x4](https://github.com/lingquan11/systolic-mac-1x4)
