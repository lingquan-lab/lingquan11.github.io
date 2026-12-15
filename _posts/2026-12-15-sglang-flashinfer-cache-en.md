---
layout: post
title: "SGLang #57264 Retrospective: Integrity-Checking the FlashInfer Stable Source Cache in CUDA CI"
date: 2026-12-15 10:40:00 +0800
categories: Project Records
tags: [开源]
lang: en
permalink: /en/2026/12/15/sglang-flashinfer-cache/
---

On 2026-12-12, my PR #57264 to sgl-project/sglang was merged into main. It fixed the CUDA CI startup failure reported in Issue #57256.

The change is small: one file, 17 added lines. The install script checked a same-version shared cache for directory existence and version, and that was it. If files were missing from the cache, nobody noticed, and the broken cache replaced the freshly installed tree.

PR: [sgl-project/sglang #57264](https://github.com/sgl-project/sglang/pull/57264), "[Fix] ci: Rebuild the stable FlashInfer source cache when it is missing packaged files", touching `scripts/ci/cuda/ci_install_dependency.sh`, merged by nvpohanh.

---

## 1. Problem and Background

On CUDA, SGLang depends on `flashinfer-python`. At startup it reads packaged C/CUDA sources and templates through FlashInfer JIT.

To pin the JIT path and share sources across jobs, the CI install script runs `stabilize_flashinfer_jit_paths()` after installing the package. That switches the package data directory to a shared stable source cache. The failure was in that step.

The symptom looked contradictory. The install log showed `flashinfer-python` installed cleanly, then service startup died with `FileNotFoundError` while loading a FlashInfer JIT template, `csrc/batch_prefill_sm90_customize_config.jinja`.

I worked through the other explanations first. The official 0.7.6.post1 wheel contains that template, so it was not an upstream packaging miss. The freshly installed `flashinfer/data` tree was complete before `stabilize_flashinfer_jit_paths()` ran, so the install itself had not failed either. After the function ran, `flashinfer/data` was a symlink into the shared cache and the template was gone.

That narrowed it down: an incomplete shared cache had overwritten a complete fresh install.

---

## 2. Core Principle

Before the fix, the rebuild decision checked two things: whether `$STABLE_FI_DIR/flashinfer-data` exists, and whether `.version` equals the required `$FI_VERSION`. If the directory was there and the version matched, the script printed `Stable flashinfer source path up to date` and trusted the cache.

What happens next is destructive. Once the cache is accepted, the function deletes the just-installed `flashinfer/data` and replaces it with a symlink into the cache.

So a same-version cache missing one packaged file still passes both checks. The top directory and version string are intact, the good install gets deleted, and startup fails on the missing template.

I want to be careful about one thing here: why the runner's cache lost a file in the first place has no host-level evidence in the public record, so I am not going to speculate. What I can point to is the script. It had no packaged-file integrity check before a destructive replacement.

For the check itself, I did not need to maintain a file list. At that point in the script, the freshly installed `$FI_DATA` tree is the complete version of the current release. I check that every file in the fresh tree exists in the cache. When FlashInfer adds or removes templates in an upgrade, that still works.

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

A few details in those 17 lines are worth noting:

1. One `STABLE_CACHE_OK` flag holds the control flow. The rebuild logic has a single exit, so I did not need copied `rm -rf`/`mkdir`/`cp -a` blocks.
2. Process substitution `< <(...)` avoids the pipeline subshell trap. With `find ... | while read`, the loop runs in a subshell and `STABLE_CACHE_OK=0` would only change the child's copy, so validation would silently do nothing. Process substitution keeps the loop body in the current shell, and `cd "$FI_DATA"` affects only the child.
3. `find` matches both `-type f` and `-type l`, so packaged symlinks are not skipped. `sed` strips the `./` prefix to get relative paths.
4. `IFS= read -r` keeps paths exact. No stripped whitespace, no swallowed backslashes.
5. The first missing file is enough. It gets logged by relative path and the loop breaks, since the whole tree is about to be rebuilt anyway.
6. The fast path is unchanged. A complete cache costs one existence pass, with no delete or copy, and the check runs only during CI dependency installation. It never touches the inference path.

The boundary is worth stating plainly. This is file-existence validation. It is not per-file hashing, and it does not sweep orphaned extra files out of the cache. It targets the failure I actually saw, missing packaged files, in 17 dependency-free lines. On the happy path the cost is one metadata traversal.

---

## 4. Data and Verification

I had three constraints to work around: the install script has no unit-test harness, pre-commit has no hook for this shell file, and I could not trigger protected CUDA CI from a fork. So I ran verification in four local layers before submitting.

First, static syntax. `bash -n` parses cleanly, process substitution and escaped parentheses included.

Then an isolated reproduction. I mocked the `python3` call (the function first queries the `tvm_ffi` path) and built a 0.7.6.post1 fresh tree plus a same-version cache with the template deleted, using Bash and coreutils only. Before the fix it printed `Stable flashinfer source path up to date (version=0.7.6.post1)`, and the template was then missing through the symlink. After the fix it logged the missing file, rebuilt the cache, and the template was available.

Then a four-scenario regression: a complete cache keeps the fast path; a version mismatch rebuilds; no cache copies fresh; a same-version incomplete cache is caught and rebuilt. The template stayed reachable through the symlink in all four.

In the PR body I marked accuracy and speed tests N/A, since no model outputs or inference path are touched, and disclosed AI assistance along with the local reproduction and scenario tests run before submission. CI checks came to 55 total: 13 success, 41 skipped, 1 failure (pr-test-finish). That is not "all green", and I did not write it up as such.

The review timeline: I submitted at 2026-12-11T09:40:08Z with a note that a new contributor cannot trigger CI and a request for a maintainer label. claude[bot] noted automated review is disabled for forks, and the Base/Extra tests showed Skipped. At 2026-12-12T05:10:52Z nvpohanh commented "Merge to unblock CI" and merged 8 seconds later.

One commit, zero inline review comments, no revision rounds, 19h30m52s from submission to merge. I think that was possible because the blocker was clear, the blast radius was small, and the evidence was complete up front, so the maintainer could decide in one review pass.

---

## 5. Pitfalls and Boundaries

1. A cache paired with "delete the good local tree, symlink to the shared one" should not be validated by version and existence alone. A matching `.version` only proves some same-version job once wrote the directory. It says nothing about whether the tree is still complete. When the fresh tree is right there, checking existence against it is the cheapest safety net I had.
2. Shell glue is unforgiving about process scope and file types. Pipeline subshells silently drop assignments, `find` without `-type l` skips symlinks, and `read` without `IFS=` and `-r` mangles paths.
3. Without a test harness, heavy hardware, or permissions, I mock the external dependencies and verify every state quadrant offline. That tells me more about boundary safety than an online pipeline that only covers the happy path.
4. For upstream PRs I try to prepare things so a maintainer can decide in one review: known facts, code causality, and unknown boundaries kept separate, no speculation about why the runner lost the file, and no inflated claims.

---

## 6. References

- PR: https://github.com/sgl-project/sglang/pull/57264
- Issue: https://github.com/sgl-project/sglang/issues/57256
