---
layout: post
title: "SGLang #57264 Retrospective: Validating the FlashInfer Stable Source Cache in CUDA CI"
date: 2026-12-15 10:40:00 +0800
categories: Project Records
tags: [开源]
lang: en
permalink: /en/2026/12/15/sglang-flashinfer-cache/
---

On 2026-12-12, my PR #57264 to sgl-project/sglang was merged into `main`, fixing the CUDA CI startup failure reported in Issue #57256.

The patch adds 17 lines to one shell script. Previously, the CI install script validated a shared same-version cache only by checking that its directory existed and its `.version` file matched. If files were missing from the cache, the check still passed and overwrote the freshly installed package tree with a symlink to the broken cache.

PR: [sgl-project/sglang #57264](https://github.com/sgl-project/sglang/pull/57264), "[Fix] ci: Rebuild the stable FlashInfer source cache when it is missing packaged files", modifying `scripts/ci/cuda/ci_install_dependency.sh`, merged by nvpohanh.

---

## 1. Problem and Background

On CUDA, SGLang depends on `flashinfer-python` and loads packaged C/CUDA sources and templates through FlashInfer's JIT layer at startup.

To keep JIT paths stable and share sources across CI jobs, the dependency installer runs `stabilize_flashinfer_jit_paths()` right after installing the wheel, switching the package's data directory to a shared source cache. That post-install step was where the failure occurred.

At first glance the logs looked contradictory: `flashinfer-python` installed cleanly, yet server startup crashed with `FileNotFoundError` while loading a FlashInfer JIT template, `csrc/batch_prefill_sm90_customize_config.jinja`.

I ruled out the upstream and install explanations first. The official `0.7.6.post1` wheel contains that template, so upstream had not omitted it during packaging. The freshly unpacked `flashinfer/data` tree was also complete right before `stabilize_flashinfer_jit_paths()` ran, ruling out a broken install. Once the function returned, `flashinfer/data` had been replaced by a symlink into the shared cache and the template was gone.

That narrowed the failure down: an incomplete shared cache had overwritten a complete fresh install.

---

## 2. Core Principle

Before the fix, the cache-rebuild check tested only two conditions: whether `$STABLE_FI_DIR/flashinfer-data` existed, and whether `.version` matched `$FI_VERSION`. Whenever the directory existed and the version string matched, the script printed `Stable flashinfer source path up to date` and trusted the cache.

Accepting the cache is destructive: the function immediately deletes the freshly unpacked `flashinfer/data` directory and replaces it with a symlink into the shared cache. As a result, a same-version cache missing a packaged file still passed both checks, wiped out the good install, and broke server startup on the missing template.

Public CI logs contain no host-level forensics showing how the runner's cache lost that file originally, so I will not speculate on the host event. The deterministic bug in the repository was in the install script: it performed a destructive replacement without verifying packaged-file integrity.

Validating the cache does not require maintaining a separate file manifest. At that point in the script, the freshly installed `$FI_DATA` directory is already on disk as the complete file tree for the current release. Checking that every file in `$FI_DATA` exists in the cache catches missing files directly and adapts automatically whenever FlashInfer adds or removes templates in future upgrades.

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

Six details in those 17 lines matter:

1. A single `STABLE_CACHE_OK` flag funnels both failure paths into one rebuild branch, avoiding duplicated `rm -rf` / `mkdir -p` / `cp -a` blocks.
2. Process substitution `< <(...)` avoids the pipeline subshell trap. With `find ... | while read`, the loop runs in a subshell and `STABLE_CACHE_OK=0` only mutates the child's copy, turning validation into a silent no-op. Process substitution keeps the loop body in the current shell while confining `cd "$FI_DATA"` to the child process.
3. `find` matches both `-type f` and `-type l` so packaged symlinks are checked alongside regular files, and `sed` strips the `./` prefix to yield clean relative paths.
4. `IFS= read -r` reads paths verbatim without stripping leading or trailing whitespace or swallowing backslashes.
5. The loop short-circuits on the first missing file, logs its relative path, and `break`s immediately since the entire cache tree is about to be rebuilt.
6. The warm-cache fast path stays intact: a complete cache adds one file-existence pass with no deletes or copies, and the check runs only during CI dependency setup, never on the runtime inference path.

Scope-wise, this checks file existence rather than per-file hashes, and it does not prune extra orphaned files from the cache. Those 17 dependency-free lines target the observed failure mode (missing packaged files) while keeping cache-hit overhead down to a single directory metadata traversal.

---

## 4. Data and Verification

Three constraints shaped testing: the install script has no unit-test harness, pre-commit defines no hook for this shell script, and external contributors cannot trigger protected CUDA CI from a fork. I verified the patch locally across four checks before opening the PR.

First, `bash -n` verified static syntax, including process substitution and the escaped `find` parentheses.

Second, I built an isolated local reproduction using only Bash and coreutils, mocking out the `python3` call at the top of the function (which queries the `tvm_ffi` path) and constructing a complete `0.7.6.post1` fresh tree alongside a same-version cache missing the Jinja template. Before the fix, the function printed `Stable flashinfer source path up to date (version=0.7.6.post1)` and left the template missing behind the symlink. After the fix, it logged `Stable flashinfer source cache is missing packaged file: csrc/batch_prefill_sm90_customize_config.jinja`, rebuilt the cache, and left the template readable through the symlink.

Third, I ran a four-case regression matrix: an intact cache (keeps the fast path without rebuilding), a version mismatch (rebuilds), no existing cache (copies fresh), and a same-version incomplete cache (caught and rebuilt). The template remained reachable through the symlink in all four cases.

Fourth, in the PR body I marked accuracy and speed benchmarks N/A because no model outputs or inference code paths were touched, and disclosed AI assistance along with the local reproduction and four-case tests. GitHub recorded 55 CI check statuses in total: 13 passed, 41 skipped, and 1 failed (`pr-test-finish`), which I report as-is rather than calling CI "all green".

Review timeline: I opened the PR at 2026-12-11T09:40:08Z noting that a first-time contributor cannot trigger CI and requesting a maintainer label. `claude[bot]` noted that automated review is disabled on fork PRs, and the Base and Extra test suites showed `Skipped`. At 2026-12-12T05:10:52Z, nvpohanh commented "Merge to unblock CI" and merged 8 seconds later.

The PR merged as a single commit with zero inline review comments and no revision rounds, 19h30m52s after submission. Because the CI blocker was clear, the blast radius was 17 lines, and the offline reproduction logs were complete up front, the maintainer could decide in a single pass.

---

## 5. Pitfalls and Boundaries

1. Any cache step that deletes a known-good local tree and symlinks to a shared directory needs more than directory-existence and `.version` checks. A matching `.version` only proves some same-version job once wrote that directory, not that the tree is still complete. When the freshly unpacked tree is already on disk, checking file existence against it is a cheap, manifest-free safeguard.
2. Shell glue is unforgiving about process scope and file types: pipeline subshells silently discard variable assignments, `find` without `-type l` misses symlinks, and `read` without `IFS=` and `-r` mangles paths.
3. When a script lacks a unit-test harness and fork PRs cannot trigger GPU runners, mocking external commands and testing all four cache states offline says more about boundary safety than an online pipeline that only exercises the warm-cache happy path.
4. Prepare upstream PRs so a maintainer can decide in one pass: keep confirmed facts, script-level causality, and unknown host history separate, do not guess why a runner lost a file, and do not overstate what CI ran.

---

## 6. References

- PR: https://github.com/sgl-project/sglang/pull/57264
- Issue: https://github.com/sgl-project/sglang/issues/57256
