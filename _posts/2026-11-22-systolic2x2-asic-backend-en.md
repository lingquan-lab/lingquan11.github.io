---
layout: post
title: "The Full Digital IC Backend Flow for a 2×2 Systolic Array, End to End"
date: 2026-11-22 20:30:00 +0800
categories: Project Records
tags: [数字IC, 脉动阵列]
image:
  path: /assets/img/posts/2026-11-22-systolic2x2-asic-backend/cover.webp
  alt: The GDS layout of the 2×2 systolic array (center crop)
lang: en
permalink: /en/2026/11/22/systolic2x2-asic-backend/
---

In my spare time I ran the complete digital IC backend for the 2×2 systolic array all the way through. https://github.com/lingquan11/systolic2x2-asic-backend  ＜This is the last long post I will publish on Spaces/Moments. From this post on, my study notes will be published on this blog.

After finishing the front-end RTL and verification, the backend went head on with a fully open-source toolchain + the SKY130 process library: formal equivalence checking - synthesis and mapping to standard cells - static timing analysis - placement and routing - generating the GDS layout - DRC - LVS - DRC checks - LVS layout-versus-netlist checks.
Unfortunately, timing missed convergence by 0.25ns in the end; DFT was not done either; and DRC/LVS were only checked with open-source tools.

And yet, the fact that I could run this entire flow through at all relied entirely on the open-source toolchain and the open-source process library. The real production environment of the IC design industry is guarded at every layer. In the end, the way this ecosystem screens newcomers is not by learning ability, but first by tickets and titles. I cannot get through that narrow gate, so knowledge and experience only circulate inside the high walls.

So next, after wrapping up the cpp matmul repository, my main line will shift to AI Infra, starting with CUDA operators: the toolchain is open-source and the open-source ecosystem is great too. Results can be public, reproducible, and discussed, and the feedback is much faster.
