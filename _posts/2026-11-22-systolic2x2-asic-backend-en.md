---
layout: post
title: "2×2 Systolic Array: Running an Open-Source Digital IC Backend Flow"
date: 2026-11-22 20:30:00 +0800
categories: Project Records
tags: [数字IC, 脉动阵列]
image:
  path: /assets/img/posts/2026-11-22-systolic2x2-asic-backend/cover.webp
  alt: GDS layout of the 2×2 systolic array (center crop)
lang: en
permalink: /en/2026/11/22/systolic2x2-asic-backend/
---

In my spare time, I ran a 2×2 systolic array all the way through a digital IC backend flow: https://github.com/lingquan11/systolic2x2-asic-backend (This is the last long note I'll post on QQ Zone and WeChat Moments; from this post on, my study notes live on this blog.)

After finishing front-end RTL and verification, I tackled the backend head-on using an all-open-source EDA toolchain and the SKY130 PDK: formal equivalence checking → standard-cell synthesis and technology mapping → static timing analysis → placement and routing → GDS layout generation → DRC and LVS (layout-versus-netlist) verification.
Post-route timing ultimately fell 0.25 ns short of closure, I left out DFT, and DRC/LVS were verified only with open-source rule decks.

Even so, the only reason I could run this entire flow on my own was that both the toolchain and the PDK are open source. Real production environments in the IC design industry are locked behind layers of access restrictions. Ultimately, that ecosystem filters newcomers not by how well they can learn, but by institutional credentials and titles first. I can't get through that narrow gate, and practical knowledge and experience mostly circulate behind those high walls.

So once I wrap up my C++ matrix multiplication repository, my main focus will shift to AI infrastructure, starting with CUDA operators. The toolchain is open, the open-source community is strong, results can be shared, reproduced, and discussed in public, and the feedback loop is much faster.
