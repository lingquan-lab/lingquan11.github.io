---
layout: post
title: "JAX #43471 Retrospective: float32 Histogram Rounding Skipped Rows When Counting Integer Tile IDs"
date: 2026-12-15 10:30:00 +0800
categories: Project Records
tags: [开源]
lang: en
permalink: /en/2026/12/15/jax-megablox-bincount/
---

On 2026-12-15, my PR #43471 to jax-ml/jax was merged, fixing Issue #43465. The production diff is a single expression, replacing a float32 `jnp.histogram` call with `jnp.bincount`.

At small tile counts nothing fails. Once the tile count reaches the thousands, float32 bin edges round onto exact integers, pushing discrete tile IDs into the next bin and causing the grouped matmul to silently skip rows.

PR: [jax-ml/jax #43471](https://github.com/jax-ml/jax/pull/43471), 1 commit, 2 files, +46/-8 lines.

---

## 1. The problem

Megablox grouped matmul (`jax/experimental/pallas/ops/tpu/megablox/gmm.py`) builds its tile schedule in `make_group_metadata`. Each of the `tiles_m` tiles is visited at least once, and whenever a non-empty group starts mid-tile, that shared tile needs an extra visit.

For large `tiles_m`, a shared tile near the end of the range was undercounted by one. Because the schedule omitted that group's visit to its starting tile, its rows inside that tile were silently skipped in `gmm` and `tgmm`. I reproduced this on CPU at `tiles_m` = 6000, 7000, and 10000.

---

## 2. Why the count went wrong

The old code counted discrete integer tile IDs with `jnp.histogram(partial_tile_ids, bins=tiles_m, range=(0, tiles_m - 1))`. Splitting an interval of length `tiles_m - 1` into `tiles_m` equal bins produces a theoretical bin width of $1 - 1/\mathrm{tiles}_m$. For bin $k = \mathrm{tiles}_m - 2$, the exact right edge is $k + 1/\mathrm{tiles}_m$, only $1/\mathrm{tiles}_m$ above the integer $k$. At all three reproduced sizes, that offset is smaller than half a float32 ULP, so round-to-nearest collapses the right edge onto $k$ itself.

Because histogram bins (except the last) are half-open `[left, right)`, integer ID $k$ fails `k < right_edge` and lands in bin `tiles_m - 1` instead. The shared tile loses a visit while the last tile gains a spurious one.

| tiles_m | k | float32 interval | 1 ULP | 0.5 ULP | 1/tiles_m | rounded right edge |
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

Counting directly in integers removes float conversion and bin-edge comparisons altogether. The `length=tiles_m` bound drops the sentinel ID `tiles_m`, matching the old `range=(0, tiles_m - 1)` filter.

---

## 4. Verification

I added a CPU-runnable `MakeGroupMetadataTest` parameterized over 6000, 7000, and 10000. It checks three invariants: the group starting mid-tile visits that shared tile, the total scheduled step count equals `tiles_m + 1`, and the global tile multiset matches `0..tiles_m - 1` plus one extra visit on the shared tile.

All three sizes failed before the fix and passed after it. I did not run the TPU kernel tests and noted that in the PR, along with disclosing AI assistance per JAX policy.

---

## 5. What I take from this

Discrete integer IDs should never be counted with a floating-point interval primitive; bounded non-negative integers belong in `bincount`. When swapping primitives, sentinel filtering needs an explicit equivalence check alongside normal inputs. Keeping control-plane scheduling tests runnable on CPU made it possible to test `tiles_m = 10000` without a TPU, and checking the full multiset locked down global invariants rather than a single point assertion (where -1 and +1 cancel out in the total count). What was tested and what was skipped belong in the PR description side by side.

Review was quick: zero comments, approval from jakevdp ("Looks great, thanks!") about two hours after submission, and copybara-service[bot] merged it shortly after.

---

## 6. References

- PR: https://github.com/jax-ml/jax/pull/43471
- Issue: https://github.com/jax-ml/jax/issues/43465
