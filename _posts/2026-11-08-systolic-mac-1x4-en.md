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

Two months into the semester. Leaving a small note here.

Today I built a 1×4 systolic array multiply-accumulate unit. The architecture comes from the classic systolic array in the textbooks, proposed by H. T. Kung in 1978 and still the core idea behind TPUs and NPUs. I built it at the smallest teaching scale, working through the implementation from scratch with Claude Code.

I went through the full digital IC front-end flow: spec, Verilog, a Python golden model to check the answers against, a self-checking testbench, and finally synthesis to a gate-level netlist. All of it ran on my computer with open-source tools. Functionality was checked in simulation, and synthesis was as far as it went. All 4 test cases passed; synthesis came out at 1859 cells and 227 flip-flops.

The code and docs are in a GitHub repo now. This is still a long way from a real IC. I'm starting with the smallest thing that actually runs, which is also my attempt to put Jeff's inspiring words into practice.

> Jeff Dean: I can understand this anxiety. The world is changing fast, and in the face of a rapidly changing future, planning is indeed hard.
>
> My advice is to learn as much as you can about the new technologies that are emerging, or are about to emerge, and learn to use them for the things you are most passionate about.

Project repository: [systolic-mac-1x4](https://github.com/lingquan11/systolic-mac-1x4)
