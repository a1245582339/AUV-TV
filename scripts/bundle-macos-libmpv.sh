#!/usr/bin/env bash
set -euo pipefail

# Bundle self-contained libmpv + libplacebo + MoltenVK + transitive Homebrew dylibs
# into src-tauri/vendor/macos/Frameworks and generate Tauri overlay config.

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT_ROOT="${1:-${REPO_ROOT}/src-tauri/vendor/macos}"
BREW_PREFIX="$(brew --prefix)"

echo "[bundle-macos-libmpv] BREW_PREFIX=${BREW_PREFIX}"
echo "[bundle-macos-libmpv] OUT_ROOT=${OUT_ROOT}"

rm -rf "${OUT_ROOT}"
mkdir -p "${OUT_ROOT}/Frameworks" "${OUT_ROOT}/vulkan/icd.d"

BREW_PREFIX="${BREW_PREFIX}" OUT_ROOT="${OUT_ROOT}" python3 - <<'PY'
import json
import os
import pathlib
import shutil
import subprocess
import sys
from collections import deque

brew_prefix = pathlib.Path(os.environ["BREW_PREFIX"]).resolve()
out_root = pathlib.Path(os.environ["OUT_ROOT"]).resolve()
fw_dir = out_root / "Frameworks"
icd_dir = out_root / "vulkan" / "icd.d"

def find_first(candidates):
    for c in candidates:
        p = pathlib.Path(c)
        if p.exists():
            return p
    return None

entry_libs = [
    ("libmpv.2.dylib", [
        brew_prefix / "lib" / "libmpv.2.dylib",
        brew_prefix / "opt" / "mpv" / "lib" / "libmpv.2.dylib",
    ]),
    ("libvulkan.1.dylib", [
        brew_prefix / "lib" / "libvulkan.1.dylib",
        brew_prefix / "opt" / "vulkan-loader" / "lib" / "libvulkan.1.dylib",
    ]),
    ("libMoltenVK.dylib", [
        brew_prefix / "opt" / "molten-vk" / "lib" / "libMoltenVK.dylib",
        brew_prefix / "lib" / "libMoltenVK.dylib",
    ]),
]

# Map bundled filename -> source path (resolved)
bundled_sources = {}
queue = deque()

for target_name, candidates in entry_libs:
    src = find_first(candidates)
    if not src:
        print(f"::error::Required macOS library missing: {target_name} (checked {candidates})", file=sys.stderr)
        sys.exit(1)
    real_src = src.resolve()
    bundled_sources[target_name] = real_src
    queue.append((target_name, real_src))

def is_system_dep(dep: str) -> bool:
    return dep.startswith("/System/Library/") or dep.startswith("/usr/lib/")

def otool_deps(path: pathlib.Path):
    out = subprocess.check_output(["otool", "-L", str(path)], text=True)
    deps = []
    for line in out.splitlines()[1:]:
        stripped = line.strip()
        if not stripped:
            continue
        dep = stripped.split(" (", 1)[0].strip()
        if dep:
            deps.append(dep)
    return deps

def otool_rpaths(path: pathlib.Path):
    out = subprocess.check_output(["otool", "-l", str(path)], text=True)
    rpaths = []
    lines = out.splitlines()
    for i, line in enumerate(lines):
        if "cmd LC_RPATH" in line:
            for j in range(i + 1, min(i + 6, len(lines))):
                if "path " in lines[j]:
                    rp = lines[j].strip().split("path ", 1)[1].split(" (offset", 1)[0].strip()
                    rpaths.append(rp)
                    break
    return rpaths

opt_lib_dirs = sorted((brew_prefix / "opt").glob("*/lib"))

def resolve_dep(dep: str, parent_src: pathlib.Path) -> pathlib.Path:
    if dep.startswith("/"):
        p = pathlib.Path(dep)
        if p.exists():
            return p.resolve()
    base = pathlib.Path(dep).name
    if dep.startswith("@loader_path/"):
        rel = dep[len("@loader_path/"):]
        cand = (parent_src.parent / rel)
        if cand.exists():
            return cand.resolve()
    if dep.startswith("@rpath/"):
        rel = dep[len("@rpath/"):]
        cand = parent_src.parent / rel
        if cand.exists():
            return cand.resolve()
        for rpath in otool_rpaths(parent_src):
            rp = rpath.replace("@loader_path", str(parent_src.parent))
            c2 = pathlib.Path(rp) / rel
            if c2.exists():
                return c2.resolve()
    # Fallback search in brew lib and opt/*/lib
    cand_lib = brew_prefix / "lib" / base
    if cand_lib.exists():
        return cand_lib.resolve()
    for d in opt_lib_dirs:
        c3 = d / base
        if c3.exists():
            return c3.resolve()
    raise FileNotFoundError(f"Could not resolve dylib dependency '{dep}' referenced by {parent_src}")

# Record per-file rewrites needed
dep_rewrites = {}

while queue:
    target_name, src_path = queue.popleft()
    dst_path = fw_dir / target_name
    if not dst_path.exists():
        shutil.copy2(src_path, dst_path)
        os.chmod(dst_path, 0o755)

    deps = otool_deps(src_path)
    rewrites = []
    for dep in deps:
        if is_system_dep(dep):
            continue
        dep_name = pathlib.Path(dep).name
        # Skip self ID entry if otool listed it
        if dep_name == target_name:
            continue
        resolved_dep = resolve_dep(dep, src_path)
        rewrites.append((dep, f"@loader_path/{dep_name}"))
        if dep_name not in bundled_sources:
            bundled_sources[dep_name] = resolved_dep
            queue.append((dep_name, resolved_dep))
    dep_rewrites[target_name] = rewrites

print(f"[bundle-macos-libmpv] Collected {len(bundled_sources)} dylibs into {fw_dir}")

# Rewrite IDs, load commands, strip brew rpaths, and re-apply ad-hoc signature (required on arm64)
for target_name in sorted(bundled_sources.keys()):
    dst_path = fw_dir / target_name
    cmd = ["install_name_tool", "-id", f"@loader_path/{target_name}"]
    seen_changes = set()
    for orig, new_ref in dep_rewrites.get(target_name, []):
        if (orig, new_ref) in seen_changes:
            continue
        seen_changes.add((orig, new_ref))
        cmd.extend(["-change", orig, new_ref])
    subprocess.check_call(cmd + [str(dst_path)])

    # Delete any hardcoded Homebrew/local rpaths so binary is 100% relocatable
    for rp in otool_rpaths(dst_path):
        if "/opt/homebrew" in rp or "/usr/local" in rp:
            subprocess.call(["install_name_tool", "-delete_rpath", rp, str(dst_path)], stderr=subprocess.DEVNULL)

    sign_identity = os.environ.get("APPLE_SIGNING_IDENTITY", "").strip() or "-"
    subprocess.check_call(["codesign", "--force", "--sign", sign_identity, str(dst_path)], stderr=subprocess.DEVNULL)

# Verify ZERO external /opt/homebrew or /usr/local references remain
leaks = []
for target_name in sorted(bundled_sources.keys()):
    dst_path = fw_dir / target_name
    for dep in otool_deps(dst_path):
        if "/opt/homebrew" in dep or "/usr/local" in dep:
            leaks.append(f"{target_name} -> {dep}")

if leaks:
    print("::error::Found unrelocated Homebrew/local dylib references:", file=sys.stderr)
    for l in leaks:
        print(f"  {l}", file=sys.stderr)
    sys.exit(1)

# Write relocatable MoltenVK ICD manifest (Contents/Resources/vulkan/icd.d -> Contents/Frameworks/libMoltenVK.dylib)
icd_manifest = {
    "file_format_version": "1.0.0",
    "ICD": {
        "library_path": "../../../Frameworks/libMoltenVK.dylib",
        "api_version": "1.4.0",
        "is_portability_driver": True,
    },
}
icd_path = icd_dir / "MoltenVK_icd.json"
icd_path.write_text(json.dumps(icd_manifest, indent=2) + "\n", encoding="utf-8")

# Write Tauri bundle overlay config with explicit framework list
framework_entries = [
    f"vendor/macos/Frameworks/{name}" for name in sorted(bundled_sources.keys())
]
overlay = {
    "bundle": {
        "macOS": {
            "frameworks": framework_entries,
        },
        "resources": {
            "vendor/macos/vulkan/icd.d/MoltenVK_icd.json": "vulkan/icd.d/MoltenVK_icd.json",
        },
    }
}
overlay_path = out_root / "tauri.bundle.json"
overlay_path.write_text(json.dumps(overlay, indent=2) + "\n", encoding="utf-8")

total_bytes = sum((fw_dir / name).stat().st_size for name in bundled_sources)
print(f"[bundle-macos-libmpv] Verified 0 leaked paths. Total Frameworks size: {total_bytes / (1024*1024):.1f} MiB")
print(f"[bundle-macos-libmpv] Wrote {icd_path} and {overlay_path}")
PY
