---
layout: post
title: "JAX #43471 Retrospective: float32 Histogram Rounding Skipped Rows When Counting Integer Tile IDs"
date: 2026-12-15 10:30:00 +0800
categories: Project Records
tags: [开源]
lang: en
permalink: /en/2026/12/15/jax-megablox-bincount/
---

On 2026-12-15, my PR #43471 to jax-ml/jax was merged, fixing Issue #43465. The production change is tiny: one float32 `jnp.histogram` replaced by `jnp.bincount`.

The bug behind it is less obvious. At small scale nothing goes wrong. Once the tile count reaches the thousands, float bin edges round onto integers, discrete IDs land in the next bin, and the matmul silently skips some rows.

PR: [jax-ml/jax #43471](https://github.com/jax-ml/jax/pull/43471), 1 commit, 2 files, +46/-8 lines.

---

## 1. The problem

Megablox grouped matmul (`jax/experimental/pallas/ops/tpu/megablox/gmm.py`) plans its schedule in `make_group_metadata`. Each of the `tiles_m` tiles gets visited at least once. When a group starts mid-tile, the shared tile needs an extra visit.

For large `tiles_m`, that shared tile near the end was undercounted by one. The group starting inside it never visited the tile, so its rows there were silently skipped in gmm/tgmm. I reproduced this on CPU at `tiles_m` = 6000, 7000, and 10000.

---

## 2. Why the count went wrong

The old code counted integer IDs with `jnp.histogram(partial_tile_ids, bins=tiles_m, range=(0, tiles_m - 1))`. An interval of length `tiles_m - 1` split into `tiles_m` bins gives a bin width of $1 - 1/\mathrm{tiles}_m$. The right edge of bin `tiles_m - 2` sits only `1/tiles_m` above the integer. At all three reproduced sizes that offset is below half a float32 ULP, so the edge rounds onto the integer itself.

The ID then falls into the next bin. The shared tile loses a visit; the last tile gains one.

| tiles_m | k | range | 1 ULP | 0.5 ULP | 1/tiles_m | rounded right edge |
|---|---|---|---|---|---|---|
| 6000 | 5998 | [4096, 8192) | 1/2048 | 1/4096 | 1/6000 | 5998.0 |
| 7000 | 6998 | [4096, 8192) | 1/2048 | 1/4096 | 1/7000 | 6998.0 |
| 10000 | 9998 | [8192, 16384) | 1/1024 | 1/2048 | 1/10000 | 9998.0 |

---

## 3. The fix

```diff
-  tile_visits = (
-      jnp.histogram(partial_tile_ids, bins=tiles_m, range=(0, tiles_m - 1))[0]
-      + 1
-  )
+  tile_visits = jnp.bincount(partial_tile_ids, length=tiles_m) + 1
```

Counting in integers removes the float conversion entirely. The sentinel ID `tiles_m` is dropped by the `length` bound, exactly as the old range filter dropped it.

---

## 4. Verification

I added a CPU-runnable `MakeGroupMetadataTest`, parameterized over 6000/7000/10000. It checks three things: the starting group visits its shared tile, the total step count equals `tiles_m + 1`, and the global tile multiset matches exactly.

All three sizes failed before the change and pass after it. I did not run the TPU kernel tests, and said so in the PR. AI assistance was disclosed per policy.

---

## 5. What I take from this

Don't count discrete integer IDs with a float interval operator. When swapping primitives, check that the sentinel path still behaves the same. Keep control-plane tests runnable without accelerator hardware, and lock global invariants rather than only the failing point. State what was tested and what was not.

Review was quiet: zero comments, approval from jakevdp ("Looks great, thanks!") about two hours after submission, then a merge by copybara-service[bot].

---

## 6. References

- PR: https://github.com/jax-ml/jax/pull/43471
- Issue: https://github.com/jax-ml/jax/issues/43465
