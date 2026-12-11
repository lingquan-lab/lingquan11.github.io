---
layout: post
title: "Two Months into the Semester: A 1×4 Systolic Array Multiply-Accumulate Unit"
date: 2026-11-08 20:00:00 +0800
categories: Project Records
tags: [数字IC, 脉动阵列]
image:
  path: /assets/img/posts/2026-11-08-systolic-mac-1x4/cover.webp
  alt: "Vivado behavioral simulation waveform: after a key press triggers it, done goes high and result_y outputs 70"
lang: en
permalink: /en/2026/11/08/systolic-mac-1x4/
---

Two months into the semester — leaving a small note.

Today I made a little thing: a 1×4 systolic array multiply-accumulate unit. Its architecture borrows from the classic systolic array in the textbooks (proposed by H. T. Kung in 1978, the core idea behind TPUs and NPUs), built at its smallest teaching scale, and I worked through the implementation from scratch in collaboration with Claude Code.

The whole process went through the digital IC front-end flow: writing the specification, writing the Verilog, using Python as a golden model to check the answers, writing a self-checking testbench, and finally synthesizing to a gate-level netlist — all done on my own computer with open-source tools, with functionality verified by simulation, going as far as synthesis to a gate-level netlist. All 4 simulation test cases passed, and synthesis produced 1859 cells and 227 flip-flops.

The code and documentation have been organized into a GitHub repository. It is still far from a real IC; I am starting from the smallest step that runs through, which is also my way of putting Jeff's inspiring words into practice.

> Jeff Dean: I can understand this anxiety. The world is changing fast, and in the face of a rapidly changing future, planning is indeed hard.
>
> My advice is to learn as much as you can about the new technologies that are emerging, or are about to emerge, and learn to use them for the things you are most passionate about.

Project repository: [systolic-mac-1x4](https://github.com/lingquan11/systolic-mac-1x4)
