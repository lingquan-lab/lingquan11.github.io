---
layout: post
title: "JAX #43471 Retrospective: float32 Histogram Rounding Skipped Rows When Counting Integer Tile IDs"
date: 2026-12-15 10:30:00 +0800
categories: Project Records
tags: [开源]
lang: en
permalink: /en/2026/12/15/jax-megablox-bincount/
---

On 2026-12-15, my PR #43471 to jax-ml/jax was merged, fixing Issue #43465. The production change is tiny — one float32 `jnp.histogram` replaced by `jnp.bincount` — but the defect is instructive: invisible at small scale, it silently skips matrix rows once the tile count reaches the thousands, because float bin edges round onto integers and push discrete IDs into the next bin.

PR: [jax-ml/jax #43471](https://github.com/jax-ml/jax/pull/43471), 1 commit, 2 files, +46/-8 lines.

---

## 1. Problem and Background

Megablox grouped matmul (`jax/experimental/pallas/ops/tpu/megablox/gmm.py`) plans its schedule in `make_group_metadata`. Each of the `tiles_m` tiles is visited at least once; a group starting mid-tile forces an extra visit to the shared tile. For large `tiles_m`, the shared tile near the end was undercounted by one, so the group starting inside it never visited that tile and its rows there were silently skipped in gmm/tgmm. Reproduced on CPU at `tiles_m` = 6000, 7000, 10000.

---

## 2. Core Principle

The old code counted integer IDs with `jnp.histogram(partial_tile_ids, bins=tiles_m, range=(0, tiles_m - 1))`. An interval of length `tiles_m - 1` split into `tiles_m` bins gives bin width $1 - 1/\mathrm{tiles}_m$; the right edge of bin `tiles_m - 2` sits only `1/tiles_m` above the integer, below half a float32 ULP at all three reproduced sizes, so it rounds onto the integer itself. The ID then falls into the next bin: the shared tile loses a visit, the last tile gains one.

| tiles_m | k | range | 1 ULP | 0.5 ULP | 1/tiles_m | rounded right edge |
|---|---|---|---|---|---|---|
| 6000 | 5998 | [4096, 8192) | 1/2048 | 1/4096 | 1/6000 | 5998.0 |
| 7000 | 6998 | [4096, 8192) | 1/2048 | 1/4096 | 1/7000 | 6998.0 |
| 10000 | 9998 | [8192, 16384) | 1/1024 | 1/2048 | 1/10000 | 9998.0 |

---

## 3. Implementation

```diff
-  tile_visits = (
-      jnp.histogram(partial_tile_ids, bins=tiles_m, range=(0, tiles_m - 1))[0]
-      + 1
-  )
+  tile_visits = jnp.bincount(partial_tile_ids, length=tiles_m) + 1
```

Integer counting removes float conversion entirely; the sentinel ID `tiles_m` is dropped by the `length` bound, exactly equivalent to the old range filter.

---

## 4. Data and Verification

New CPU-runnable `MakeGroupMetadataTest` parameterized over 6000/7000/10000, with three assertions: the starting group visits its shared tile, total steps equal `tiles_m + 1`, and the global tile multiset matches exactly. All three sizes failed before, pass after. TPU kernel tests were not run, stated in the PR; AI assistance disclosed per policy.

---

## 5. Pitfalls and Boundaries

Never count discrete integer IDs with a float interval operator; verify sentinel-path equivalence when swapping primitives; decouple control-plane tests from accelerator hardware; lock global invariants, not just the failing point; state what was and was not tested. Review: zero comments, approved by jakevdp ("Looks great, thanks!") about two hours after submission, merged by copybara-service[bot].

---

## 6. References

- PR: https://github.com/jax-ml/jax/pull/43471
- Issue: https://github.com/jax-ml/jax/issues/43465
