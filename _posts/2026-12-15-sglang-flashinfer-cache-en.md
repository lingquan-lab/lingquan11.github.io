---
layout: post
title: "SGLang #57264 Retrospective: Integrity-Checking the FlashInfer Stable Source Cache in CUDA CI"
date: 2026-12-15 10:40:00 +0800
categories: Project Records
tags: [开源]
lang: en
permalink: /en/2026/12/15/sglang-flashinfer-cache/
---

On 2026-12-12, my PR #57264 to sgl-project/sglang was merged, fixing the CUDA CI startup failure reported in Issue #57256. The change is one file and 17 added lines: a cache-validation gap in the dependency install script where a same-version shared cache was checked for directory existence and version only, never for file integrity, so a broken cache replaced the freshly installed good tree.

PR: [sgl-project/sglang #57264](https://github.com/sgl-project/sglang/pull/57264), "[Fix] ci: Rebuild the stable FlashInfer source cache when it is missing packaged files", touching `scripts/ci/cuda/ci_install_dependency.sh`, merged by nvpohanh.

---

## 1. Problem and Background

On CUDA, SGLang depends on `flashinfer-python` and reads its packaged C/CUDA sources and templates through FlashInfer JIT at startup. To pin the JIT path and share sources across jobs, the CI install script runs `stabilize_flashinfer_jit_paths()` after installing the package, switching the package data directory to a shared stable source cache. The failure lived on that post-install path-stabilization chain.

The symptom looked contradictory: install logs showed `flashinfer-python` installed cleanly, yet service startup died with `FileNotFoundError` while loading a FlashInfer JIT template, `csrc/batch_prefill_sm90_customize_config.jinja`.

Elimination first. The official 0.7.6.post1 wheel contains that template, ruling out an upstream packaging miss. The freshly installed `flashinfer/data` tree was complete before `stabilize_flashinfer_jit_paths()` ran, ruling out install failure. After the function ran, `flashinfer/data` was a symlink into the shared cache and the template was gone. The boundary is exact: an incomplete shared cache overwrote a complete fresh install.

---

## 2. Core Principle

Before the fix, the rebuild decision looked at two pieces of metadata: whether `$STABLE_FI_DIR/flashinfer-data` exists, and whether `.version` equals the required `$FI_VERSION`. Directory present plus version match meant the script printed `Stable flashinfer source path up to date` and trusted the cache.

The follow-up action is destructive: once the cache is accepted, the function deletes the just-installed `flashinfer/data` and replaces it with a symlink into the cache. So a same-version cache missing one packaged file still passes both checks — top directory and version string intact — the good install is deleted, and startup explodes on the missing template.

One attribution boundary matters: why the runner's cache lost a file in the first place has no host-level evidence in the public record, so no speculation. The deterministic defect is in the script: no packaged-file integrity check before a destructive replacement.

The validation baseline needs no maintained file list. At that point in the script, the freshly installed `$FI_DATA` tree is the complete ground truth for the current version. Checking that every file of the fresh tree exists in the cache adapts automatically when FlashInfer adds or removes templates.

---

## 3. Implementation

```diff
     FI_VERSION="${FLASHINFER_PYTHON_REQUIRED}"
+    STABLE_CACHE_OK=1
     if [ ! -d "$STABLE_FI_DIR/flashinfer-data" ] || [ "$(cat "$STABLE_FI_DIR/.version" 2>/dev/null)" != "$FI_VERSION" ]; then
+        STABLE_CACHE_OK=0
+    else
+        # A same-version cache can still be incomplete (e.g. a runner lost a
+        # packaged file); accepting it would delete the freshly installed
+        # tree below and replace it with the broken cache. Require every
+        # file of the fresh install to exist in the cache, otherwise fall
+        # through and rebuild the cache from the fresh install.
+        while IFS= read -r rel_file; do
+            if [ ! -e "$STABLE_FI_DIR/flashinfer-data/$rel_file" ]; then
+                echo "Stable flashinfer source cache is missing packaged file: $rel_file"
+                STABLE_CACHE_OK=0
+                break
+            fi
+        done < <(cd "$FI_DATA" && find . \( -type f -o -type l \) | sed 's|^\./||')
+    fi
+    if [ "$STABLE_CACHE_OK" != "1" ]; then
         rm -rf "$STABLE_FI_DIR"
         mkdir -p "$STABLE_FI_DIR"
         cp -a "$FI_DATA" "$STABLE_FI_DIR/flashinfer-data"
```

Details inside those 17 lines:

1. A single `STABLE_CACHE_OK` flag converges control flow; rebuild logic keeps one exit instead of copied `rm -rf`/`mkdir`/`cp -a` blocks.
2. Process substitution `< <(...)` avoids the pipeline subshell trap: `find ... | while read` runs the loop in a subshell, so `STABLE_CACHE_OK=0` would modify only the child's copy and validation would silently do nothing. With process substitution the loop body stays in the current shell, and `cd "$FI_DATA"` affects only the child.
3. `find` matches both `-type f` and `-type l`, so packaged symlinks are not skipped; `sed` strips the `./` prefix for relative paths.
4. `IFS= read -r` keeps paths exact — no stripped whitespace, no swallowed backslashes.
5. Fail fast: the first missing file is logged by relative path and the loop breaks; the whole tree is about to be rebuilt anyway.
6. The fast path is unchanged: a complete cache costs one existence pass, no delete or copy; the check runs only during CI dependency installation, never on the inference path.

The boundary, stated plainly: this is file-existence validation, not per-file hashing, and it does not sweep orphaned extra files out of the cache. It targets the observed failure shape — missing packaged files — with 17 dependency-free lines and one metadata traversal on the happy path.

---

## 4. Data and Verification

Three constraints shaped verification: the install script has no unit-test harness, pre-commit has no hook for this shell file, and an external contributor cannot trigger protected CUDA CI from a fork. So verification ran in four local layers before submission.

Static syntax: `bash -n` parses cleanly, process substitution and escaped parentheses included.

Isolated reproduction: mock the `python3` call (the function first queries the `tvm_ffi` path), build a 0.7.6.post1 fresh tree and a same-version cache with the template deleted, Bash plus coreutils only. Before: `Stable flashinfer source path up to date (version=0.7.6.post1)`, then the template is missing through the symlink. After: the missing-file log line, cache rebuilt, template available.

Four-scenario regression: complete cache keeps the fast path; version mismatch rebuilds; no cache copies fresh; same-version incomplete cache is caught and rebuilt. The template stays reachable through the symlink in all four.

The PR body marks accuracy and speed tests N/A (no model outputs or inference path touched) and discloses AI assistance with local reproduction and scenario tests run before submission. CI checks: 55 total, 13 success, 41 skipped, 1 failure (pr-test-finish) — not "all green".

Review timeline: submitted 2026-12-11T09:40:08Z with a note that a new contributor cannot trigger CI; claude[bot] noted automated review is disabled for forks; Base/Extra tests showed Skipped. At 2026-12-12T05:10:52Z nvpohanh commented "Merge to unblock CI" and merged 8 seconds later. One commit, zero inline review comments, no revision rounds, 19h30m52s submission to merge. A clear blocker, a small blast radius, and evidence complete up front let the maintainer decide in one review pass.

---

## 5. Pitfalls and Boundaries

1. A cache paired with "delete the good local tree, symlink to the shared one" must never be validated by version and existence alone. A matching `.version` only proves some same-version job once wrote the directory, not that the tree is still complete; when the fresh tree is in hand, existence-checking against it is the cheapest safety net.
2. Shell glue demands exact process-scope and file-type semantics: pipeline subshells silently drop assignments, `find` without `-type l` skips symlinks, `read` without `IFS=` and `-r` mangles paths.
3. Without a test harness, heavy hardware, or permissions, mock external dependencies and verify every state quadrant offline; that proves boundary safety better than an online pipeline covering only the happy path.
4. Prepare upstream PRs to a "decidable in one review" standard: known facts, code causality, and unknown boundaries separated, no speculation about why the runner lost the file, no inflated claims.

---

## 6. References

- PR: https://github.com/sgl-project/sglang/pull/57264
- Issue: https://github.com/sgl-project/sglang/issues/57256
