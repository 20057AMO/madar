#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
# Madar — VS Code (code-server) image hardening: the SINGLE enforcement point.
#
# Why this exists as a script and not as Dockerfile lines: `dpkg -i` restores the
# pristine /usr/lib/code-server. code-server-update.ts (interactive update) and
# updates-boot.ts (boot re-apply) both run it at runtime, so anything that is not
# re-applied after a dpkg install silently resurrects the whole Copilot payload
# (215 MB of native binaries under @microsoft/copilot-sdk-linux-x64 alone on
# 4.149; ~127 MB under @github on 4.138) and the ~270 MB RAM sidecar it spawns
# on every boot. One script, called from the image build, from every dpkg call
# site and from the boot sync, is the only shape that stays correct across a
# version bump.
#
# Modes
#   capture  Snapshot the computed restore closure into /opt/madar/ide-builtin.
#            Image build only, while the pristine tree is intact, BEFORE the deb
#            is deleted — the closure can only be computed from the UNSLIMMED
#            tree, and dpkg has already discarded the deb by the time anything
#            runs at runtime. The Dockerfile asserts the captured dir is
#            populated, because a capture that silently no-oped (absent tree)
#            would otherwise reach `verify`, which no-ops on the same condition,
#            and a broken image would build green.
#   apply    Restore that closure, re-apply the keep-list slimming, and replace
#            every DISCOVERED Copilot package with a stub (a release that ships
#            none is a no-op, never an error). Idempotent.
#   verify   Assert every invariant; exit 1 with a precise message on violation.
#
# The closure is COMPUTED, not named. vscode.git declares
# extensionDependencies:["vscode.git-base"], so a name-based delete-list silently
# deleted the Git extension's only dependency and Source Control died at
# "Scanning folder for Git repositories..." forever. Starting from the keep-list
# roots and walking extensionDependencies transitively means a future built-in
# that declares a new dependency restores it without anyone editing a list.
#
# TREE-ABSENT CONTRACT (deliberate, load-bearing): component-updates.test.ts
# builds fake code-server debs whose payload is a single `version` file, so a
# legitimate `dpkg -i` WIPES /usr/lib/code-server. An absent extensions tree is
# therefore a GRACEFUL NO-OP (exit 0, no writes) in every mode — only a tree that
# is PRESENT but violates an invariant fails. Hardening must never be able to
# break an update flow or a boot on an install that does not carry this layer.
#
# No `set -e`: every step is explicitly guarded so verify can report exactly which
# invariant broke instead of dying on the first non-zero exit.
# ─────────────────────────────────────────────────────────────────────────────
set -uo pipefail

CS_ROOT="${WSD_CODE_SERVER_ROOT:-/usr/lib/code-server}"
VSCODE_ROOT="$CS_ROOT/lib/vscode"
EXT_DIR="$VSCODE_ROOT/extensions"
SAVED_DIR="${WSD_IDE_BUILTIN_DIR:-/opt/madar/ide-builtin}"

# Built-in extension ids (publisher.name) Madar keeps. A KEEP-list, not a
# delete-list: the old rm list used unprefixed dir names that did not match the
# real ones (ms-vscode.js-debug-companion, ms-vscode.vscode-js-profile-table),
# so two dirs silently survived every build. Anything not listed here is pruned,
# which is what makes the layer version-bump-safe: a renamed or new built-in is
# removed without anyone naming it, and nothing is removed by a stale name.
#
# A root listed here is kept even when NOTHING declares it — the closure walk only
# starts from these ids. `vscode.github-authentication` is such a case (empty
# extensionDependencies) and registers the `github` auth provider, so pruning it
# cost a 404 plus an activation failure on every IDE load (see docs/ARCHITECTURE.md).
#
# Keep this string free of comment and blank lines: keep_ids() reads EVERY
# non-empty line as an id, and I4 fails the build on one that is not real.
KEEP_LIST='vscode.cpp
vscode.css-language-features
vscode.css
vscode.docker
vscode.emmet
vscode.git
vscode.github-authentication
vscode.handlebars
vscode.html-language-features
vscode.html
vscode.javascript
vscode.json-language-features
vscode.json
vscode.less
vscode.log
vscode.make
vscode.markdown
vscode.markdown-language-features
vscode.markdown-math
vscode.merge-conflict
ms-vscode.js-debug
vscode.builtin-notebook-renderers
vscode.npm
vscode.php-language-features
vscode.python
vscode.references-view
vscode.scss
vscode.shellscript
vscode.sql
vscode.terminal-suggest
vscode.theme-defaults
vscode.vscode-modern-icons
vscode.vscode-theme-seti
vscode.typescript
vscode.typescript-language-features
vscode.xml
vscode.yaml'

# I5 band. Wide on purpose: it guards a CATASTROPHIC prune (a keep-list that no
# longer matches the tree, an apply against the wrong root), not a single rename.
MIN_BUILTIN_DIRS="${WSD_IDE_MIN_BUILTIN_DIRS:-30}"
MAX_BUILTIN_DIRS="${WSD_IDE_MAX_BUILTIN_DIRS:-50}"

ELF_MAGIC=$(printf '\177ELF')
MODE="${1:-verify}"

log() { printf 'ide-hardening[%s]: %s\n' "$MODE" "$*"; }
fail() { printf 'ide-hardening[%s]: %s\n' "$MODE" "$*" >&2; exit 1; }
tree_present() { [ -d "$EXT_DIR" ]; }
dir_bytes() { du -sb "$1" 2>/dev/null | cut -f1; }
in_list() { local n="$1"; shift; local x; for x in "$@"; do [ "$x" = "$n" ] && return 0; done; return 1; }
keep_ids() { local l; while IFS= read -r l; do [ -n "$l" ] && printf '%s\n' "$l"; done <<< "$KEEP_LIST"; }

# id<TAB>dir for every built-in dir that carries a package.json (the directory
# IS the manifest for built-ins — there is no extensions.json).
builtin_map() {
  local d id
  for d in "$EXT_DIR"/*/; do
    [ -f "$d/package.json" ] || continue
    id=$(jq -r '(.publisher // "?") + "." + (.name // "?")' "$d/package.json" 2>/dev/null)
    [ -n "$id" ] && [ "$id" != "null" ] && printf '%s\t%s\n' "$id" "${d%/}"
  done
  return 0
}

map_dir() { awk -F'\t' -v id="$1" '$1 == id { print $2; exit }'; }
map_has() { awk -F'\t' -v id="$1" '$1 == id { found = 1 } END { exit !found }'; }

# ── Copilot payload discovery ──────────────────────────────────────────────
# The payload has NO stable path across releases. code-server 4.138 shipped
# lib/vscode/node_modules/@github/{copilot,copilot-sdk,copilot-sdk-linux-x64};
# 4.149 ships @microsoft/copilot-sdk{,-linux-x64} there and NO @github at all
# (the only @github left sits inside the GitHub.copilot-chat extension, which
# the keep-list prunes). Naming one version's directory is exactly how a 127 MB
# package then a 215 MB one each shipped while every named check stayed green.
# Discovery therefore enumerates both shapes at ANY depth under lib/vscode, and
# a release that ships neither is a tolerated no-op — never a build break.
#
# One pruned find, two root shapes:
#   .../node_modules/@github                 → a SCOPE dir: stub each package in it
#   .../node_modules/@microsoft/copilot-sdk* → a PACKAGE dir: stub it itself
# `-prune` stops descent AT the match, so a scope is never walked into twice and
# a package's own nested node_modules is never reported as a second root. The
# manifest — not the name — decides which shape a root is.
copilot_roots() {
  [ -d "$VSCODE_ROOT" ] || return 0
  find "$VSCODE_ROOT" \
    \( -type d -path '*/node_modules/@github' -o -type d -path '*/node_modules/@microsoft/copilot-sdk*' \) \
    -prune -print 2>/dev/null | sort
}

copilot_root_is_package() { [ -f "$1/package.json" ]; }

# Every package to stub, one dir per line. Takes the roots from `copilot_roots`
# as $1 so a whole checker costs ONE tree walk.
copilot_packages() {
  local roots="$1" root p
  while IFS= read -r root; do
    [ -n "$root" ] || continue
    if copilot_root_is_package "$root"; then
      printf '%s\n' "$root"
      continue
    fi
    for p in "$root"/*/; do
      p="${p%/}"
      [ -f "$p/package.json" ] && printf '%s\n' "$p"
    done
  done <<< "$roots"
}

# Package name from a package DIR (manifest first, dir name as fallback).
copilot_pkg_name() {
  local name
  name=$(jq -r '.name // empty' "$1/package.json" 2>/dev/null)
  [ -n "$name" ] || name=$(basename "$1")
  printf '%s\n' "$name"
}

# The named bindings the code-server bundle imports STATICALLY from a Copilot
# package, per package, so an imported stub exports exactly what the bundle
# destructures (4.149's bundle imports five names from @microsoft/copilot-sdk).
# Discovered roots are skipped: they are the stubs being verified, not evidence.
copilot_named_exports() {
  [ -d "$VSCODE_ROOT" ] || return 0
  command -v python3 >/dev/null 2>&1 || return 0
  python3 - "$VSCODE_ROOT" "$1" <<'PY' | sort -u
import os
import re
import sys

root = sys.argv[1]
skips = [os.path.realpath(p) for p in sys.argv[2].splitlines() if p]
spec = r'((?:@github/[A-Za-z0-9._-]+)|(?:@microsoft/copilot-sdk[A-Za-z0-9._-]*))'
patterns = [
    re.compile(r'(?:import|export)\s*(?:[A-Za-z_$][A-Za-z0-9_$]*\s*,\s*)?\{([^}]*)\}\s*from\s*(["\'])' + spec + r'\2', re.S),
    re.compile(r'(?:const|let|var)\s*\{([^}]*)\}\s*=\s*require\s*\(\s*(["\'])' + spec + r'\2\s*\)', re.S),
]
valid = re.compile(r'[A-Za-z_$][A-Za-z0-9_$]*\Z')


def skipped(path):
    real = os.path.realpath(path)
    return any(real == s or real.startswith(s + os.sep) for s in skips)


for dirpath, dirnames, filenames in os.walk(root):
    dirnames[:] = [d for d in dirnames if not skipped(os.path.join(dirpath, d))]
    for filename in filenames:
        if not filename.endswith(('.js', '.mjs', '.cjs')):
            continue
        try:
            with open(os.path.join(dirpath, filename), encoding='utf-8', errors='ignore') as handle:
                source = handle.read()
        except OSError:
            continue
        for pattern in patterns:
            for match in pattern.finditer(source):
                for item in match.group(1).split(','):
                    item = item.strip()
                    if not item or item.startswith('type '):
                        continue
                    item = re.split(r'\s+as\s+|\s*:\s*', item, maxsplit=1)[0].strip()
                    if item == 'default' or not valid.fullmatch(item):
                        continue
                    print('%s\t%s' % (match.group(3), item))
PY
}

saved_ids() {
  local d id
  [ -d "$SAVED_DIR" ] || return 0
  for d in "$SAVED_DIR"/*/; do
    [ -f "$d/package.json" ] || continue
    id=$(jq -r '(.publisher // "?") + "." + (.name // "?")' "$d/package.json" 2>/dev/null)
    [ -n "$id" ] && [ "$id" != "null" ] && printf '%s\n' "$id"
  done
  return 0
}

# ── capture ────────────────────────────────────────────────────────────────
cmd_capture() {
  tree_present || { log "extensions tree absent ($EXT_DIR) — nothing to capture"; return 0; }
  command -v jq >/dev/null 2>&1 || fail "jq is required to compute the extension map"

  local map; map=$(builtin_map)
  [ -n "$map" ] || fail "no built-in extension found under $EXT_DIR — refusing to capture an empty closure"

  # Roots: every keep-list id present in the pristine tree. Walking from ALL of
  # them (not just vscode.git) means any kept extension's own
  # extensionDependencies are captured too, so the closure cannot fall behind a
  # future built-in.
  local -a closure_roots=() queue=() seen=() ids=()
  while IFS= read -r id; do
    [ -n "$id" ] || continue
    printf '%s\n' "$map" | map_has "$id" && closure_roots+=("$id")
  done < <(keep_ids)

  [ "${#closure_roots[@]}" -gt 0 ] || fail "no keep-list extension resolved in the pristine tree (map has $(printf '%s\n' "$map" | wc -l) dirs) — the keep list does not match this code-server version"

  queue=("${closure_roots[@]}")
  while [ "${#queue[@]}" -gt 0 ]; do
    id="${queue[0]}"
    queue=("${queue[@]:1}")
    in_list "$id" "${seen[@]+"${seen[@]}"}" && continue
    seen+=("$id")
    local resolved deps dep
    resolved=$(printf '%s\n' "$map" | map_dir "$id")
    [ -n "$resolved" ] || continue
    deps=$(jq -r '(.extensionDependencies // [])[]?' "$resolved/package.json" 2>/dev/null)
    while IFS= read -r dep; do
      [ -n "$dep" ] && queue+=("$dep")
    done <<< "$deps"
  done
  ids=("${seen[@]}")

  rm -rf "$SAVED_DIR"
  mkdir -p "$SAVED_DIR" || fail "cannot create $SAVED_DIR"
  local copied=0
  for id in "${ids[@]}"; do
    local src; src=$(printf '%s\n' "$map" | map_dir "$id")
    if [ -n "$src" ] && [ -d "$src" ]; then
      cp -a "$src" "$SAVED_DIR/$(basename "$src")" || fail "failed to save the closure member $id"
      copied=$((copied + 1))
    else
      log "warning: closure member $id does not resolve in the pristine tree — not saved"
    fi
  done
  log "captured the restore closure ($copied dirs, ${#ids[@]} ids): ${ids[*]}"
}

# ── Copilot payload stubs ──────────────────────────────────────────────────
# The code-server bundle STATICALLY imports these packages, so deleting them
# logs a fatal ERR_MODULE_NOT_FOUND at every boot. Every DISCOVERED package is
# therefore REPLACED by a stub (rm -rf + recreate, so no leftover dist bundle
# survives), and the flavour is chosen structurally from that package's own
# manifest rather than from its name: a package that declares `bin` is SPAWNED
# as an executable, so its stub exits 0; everything else is imported, so its
# stub exports the names the bundle imports statically, or {} when there are
# none.
#
# `spawned` when the package declares `bin` (it is executed, so the stub must
# exit 0 immediately), `imported` otherwise (the stub must export the named
# bindings discovered in the bundle, or {} when none are discoverable).
# SINGLE definition, shared by the writer and the checkers below: as two
# hand-written jq expressions they disagreed on a package with no `bin` field at
# all — the writer emitted an import stub while the checker demanded an exit
# stub, and the build failed on its own invariant. The writer and the checkers
# must never be allowed to define "what a correct stub is" separately.
copilot_stub_kind() {
  jq -r 'if has("bin") and (.bin != null) then "spawned" else "imported" end' "$1" 2>/dev/null \
    || echo "imported"
}

# Every bin name of a `spawned` package points at the same exit-0 index.js.
# Only valid when copilot_stub_kind said `spawned`.
copilot_stub_bin_json() {
  jq -c 'if (.bin | type) == "string" then {(.bin): "index.js"} else (.bin | with_entries(.value = "index.js")) end' "$1" 2>/dev/null
}

# Writes the stubs for every package under the discovered roots ($1). A tree
# that ships no Copilot payload is a NO-OP with one log line: it must never
# fabricate an @github or @microsoft directory the deb does not carry.
write_copilot_stubs() {
  local roots="$1" packages named_map
  packages=$(copilot_packages "$roots")
  if [ -z "$packages" ]; then
    log "no Copilot payload discovered under $VSCODE_ROOT — nothing to stub"
    return 0
  fi
  named_map=$(copilot_named_exports "$roots")

  local pkg name kind bin_json exports sym stub_body stubbed=0
  while IFS= read -r pkg; do
    [ -n "$pkg" ] || continue
    name=$(copilot_pkg_name "$pkg")
    kind=$(copilot_stub_kind "$pkg/package.json")
    bin_json=""
    # Read the REAL bin map before the manifest is replaced: the command name
    # the host spawns by is whatever this declares (copilot-linux-x64 says
    # `github-copilot`, not @github/copilot-linux-x64), and a stub published
    # under a synthesised name leaves the original entry dangling.
    [ "$kind" = "spawned" ] && bin_json=$(copilot_stub_bin_json "$pkg/package.json")
    rm -rf "$pkg" || { log "warning: could not replace the Copilot package $name"; continue; }
    mkdir -p "$pkg" || { log "warning: could not recreate the Copilot package $name"; continue; }
    if [ "$kind" = "spawned" ]; then
      printf '{"name":"%s","version":"0.0.0","main":"index.js","bin":%s}\n' "$name" "$bin_json" > "$pkg/package.json"
      printf '#!/usr/bin/env node\nprocess.exit(0)\n' > "$pkg/index.js"
      chmod +x "$pkg/index.js"
      log "stubbed the spawned Copilot package $name (bin $(jq -r '.bin | if type == "string" then . else keys | join(",") end' "$pkg/package.json"))"
    else
      exports=$(printf '%s\n' "$named_map" | awk -F'\t' -v want="$name" '$1 == want { print $2 }' | sort -u | paste -sd, -)
      stub_body=""
      while IFS= read -r sym; do
        [ -n "$sym" ] || continue
        stub_body="${stub_body}module.exports.$sym=function(){};"
      done <<< "$(printf '%s\n' "$exports" | tr ',' '\n')"
      [ -n "$stub_body" ] || stub_body='module.exports={}'
      printf '{"name":"%s","version":"0.0.0","main":"index.js"}\n' "$name" > "$pkg/package.json"
      printf '%s\n' "$stub_body" > "$pkg/index.js"
      log "stubbed the imported Copilot package $name"
    fi
    stubbed=$((stubbed + 1))
  done <<< "$packages"
  log "stubbed $stubbed Copilot package(s) across $(printf '%s\n' "$roots" | grep -c .) payload root(s)"
  return 0
}

# ── apply ──────────────────────────────────────────────────────────────────
cmd_apply() {
  tree_present || { log "extensions tree absent ($EXT_DIR) — skipping (tree-absent contract)"; return 0; }

  local d base id restored=0 pruned=0
  if [ -d "$SAVED_DIR" ]; then
    for d in "$SAVED_DIR"/*/; do
      [ -d "$d" ] || continue
      base=$(basename "$d")
      [ -f "$EXT_DIR/$base/package.json" ] && continue
      if cp -a "$d" "$EXT_DIR/$base" 2>/dev/null; then
        restored=$((restored + 1))
      else
        log "warning: could not restore the closure member $base"
      fi
    done
  else
    log "warning: no captured closure at $SAVED_DIR — only the keep-list is enforced"
  fi

  local map; map=$(builtin_map)
  local -a kept=() restored_ids=()
  while IFS= read -r id; do [ -n "$id" ] && kept+=("$id"); done < <(keep_ids)
  while IFS= read -r id; do [ -n "$id" ] && restored_ids+=("$id"); done < <(saved_ids)
  while IFS=$'\t' read -r id d; do
    [ -n "$id" ] || continue
    in_list "$id" "${kept[@]+"${kept[@]}"}" && continue
    in_list "$id" "${restored_ids[@]+"${restored_ids[@]}"}" && continue
    if rm -rf "$d" 2>/dev/null; then pruned=$((pruned + 1)); fi
  done <<< "$map"

  local roots; roots=$(copilot_roots)
  write_copilot_stubs "$roots" || log "warning: the Copilot stubs could not be written"

  log "apply OK — closure restored: $restored, pruned: $pruned, Copilot roots: $(printf '%s\n' "$roots" | grep -c .), built-in dirs: $(builtin_map | wc -l)"
}

# ── verify ─────────────────────────────────────────────────────────────────
check_i1_copilot_absent() {
  [ -d "$EXT_DIR/copilot" ] && fail "I1: $EXT_DIR/copilot exists — the Copilot extension directory is back"
  return 0
}

check_i2_copilot_payload_absent() {
  # Structural, NOT name-based: every discovered payload root must be tiny and
  # ELF-free, the whole payload has a ceiling of its own (a second root can slip
  # under the per-root limit), and every discovered package must carry the
  # writer's 0.0.0 marker — which is what still catches a REAL package that is
  # small enough to fit. Absence of any payload is a pass: a release that ships
  # none has nothing to stub and nothing to verify.
  local roots="$1"
  if [ -z "$roots" ]; then
    log "no Copilot payload discovered under $VSCODE_ROOT — nothing to verify"
    return 0
  fi
  local root elf bytes total=0
  while IFS= read -r root; do
    [ -n "$root" ] || continue
    elf=$(find "$root" -type f -exec grep -lFa -- "$ELF_MAGIC" {} + 2>/dev/null | head -3)
    [ -z "$elf" ] || fail "I2: an ELF executable is present under $root ($elf) — a real Copilot binary payload is back"
    bytes=$(dir_bytes "$root")
    [ -n "$bytes" ] || fail "I2: cannot measure $root"
    [ "$bytes" -lt 2097152 ] || fail "I2: $root is $bytes bytes (>= 2 MiB) — a real Copilot payload survived (a package outside the discovered set?)"
    total=$((total + bytes))
  done <<< "$roots"
  [ "$total" -lt 2097152 ] || fail "I2: the Copilot payload totals $total bytes (>= 2 MiB) — real payload survives across $VSCODE_ROOT"
  local pkg name version kind pkg_bytes
  while IFS= read -r pkg; do
    [ -n "$pkg" ] || continue
    [ -f "$pkg/package.json" ] || fail "I2: $pkg has no package.json — an import of it would fail"
    name=$(copilot_pkg_name "$pkg")
    version=$(jq -r '.version // empty' "$pkg/package.json" 2>/dev/null)
    [ "$version" = "0.0.0" ] || fail "I2: the real Copilot package $name is back (version '${version:-none}', not a 0.0.0 stub)"
    kind=$(copilot_stub_kind "$pkg/package.json")
    if [ "$kind" = "spawned" ]; then
      # A package with a `bin` is SPAWNED: a stub that ran real work (or hung)
      # would be worse than one that exits immediately.
      pkg_bytes=$(dir_bytes "$pkg")
      { [ -n "$pkg_bytes" ] && [ "$pkg_bytes" -lt 1048576 ]; } \
        || fail "I2: the spawned package $name is ${pkg_bytes:-unmeasurable} bytes (>= 1 MiB) — the real sidecar payload is back"
      grep -qF 'process.exit(0)' "$pkg/index.js" 2>/dev/null \
        || fail "I2: $name/index.js does not exit 0 — a forced spawn would actually run"
    else
      [ -f "$pkg/index.js" ] || fail "I2: $name/index.js is missing — an import of it would fail"
    fi
  done <<< "$(copilot_packages "$roots")"
  return 0
}

check_i3_js_stubs() {
  # Every DISCOVERED package that is IMPORTED rather than spawned must export
  # the named bindings the bundle imports statically, or {} when it imports
  # none; a surviving dist bundle here is both dead weight and a sign the
  # replace-in-place approach came back. No discovered package (or no python3
  # on a tree with none) means there is nothing this invariant can assert.
  local roots="$1" packages; packages=$(copilot_packages "$roots")
  [ -n "$packages" ] || return 0
  command -v python3 >/dev/null 2>&1 || fail "I3: python3 is required to derive Copilot named exports from the bundle"
  local named_map; named_map=$(copilot_named_exports "$roots")
  local pkg name bytes required sym
  while IFS= read -r pkg; do
    [ -n "$pkg" ] || continue
    [ "$(copilot_stub_kind "$pkg/package.json" 2>/dev/null)" = "imported" ] || continue
    name=$(copilot_pkg_name "$pkg")
    bytes=$(dir_bytes "$pkg")
    [ -n "$bytes" ] || fail "I3: cannot measure $pkg"
    [ "$bytes" -lt 65536 ] || fail "I3: the imported package $name is $bytes bytes (>= 64 KiB) — the real SDK payload is back"
    required=$(printf '%s\n' "$named_map" | awk -F'\t' -v want="$name" '$1 == want { print $2 }' | sort -u | paste -sd, -)
    if [ -n "$required" ]; then
      while IFS= read -r sym; do
        [ -n "$sym" ] || continue
        grep -qF "module.exports.$sym=function(){}" "$pkg/index.js" 2>/dev/null \
          || fail "I3: $name/index.js does not export the required named binding $sym"
      done <<< "$(printf '%s\n' "$required" | tr ',' '\n')"
    else
      grep -qF 'module.exports={}' "$pkg/index.js" 2>/dev/null \
        || fail "I3: $name/index.js does not export an empty object"
    fi
  done <<< "$packages"
  return 0
}

check_i4_dependencies_resolve() {
  # The captured closure is a VERIFY precondition, not just an apply input: it
  # lives in /opt/madar, which no dpkg install ever touches, so losing it means
  # a broken image. Verifying without it would let a build ship an image whose
  # next dpkg upgrade cannot restore vscode.git-base at all.
  if [ ! -d "$SAVED_DIR" ] || [ -z "$(saved_ids)" ]; then
    fail "I4: no captured restore closure at $SAVED_DIR — a dpkg install could not restore vscode.git-base"
  fi
  local map; map=$(builtin_map)
  [ -n "$map" ] || fail "I4: no built-in extension found under $EXT_DIR"
  local -a kept=() queue=() seen=()
  local id resolved deps dep
  while IFS= read -r id; do [ -n "$id" ] && kept+=("$id"); done < <(keep_ids)
  queue=("${kept[@]}")
  while [ "${#queue[@]}" -gt 0 ]; do
    id="${queue[0]}"
    queue=("${queue[@]:1}")
    in_list "$id" "${seen[@]+"${seen[@]}"}" && continue
    seen+=("$id")
    resolved=$(printf '%s\n' "$map" | map_dir "$id")
    if [ -z "$resolved" ]; then
      in_list "$id" "${kept[@]+"${kept[@]}"}" \
        && fail "I4: keep-list extension $id is missing from $EXT_DIR"
      continue
    fi
    deps=$(jq -r '(.extensionDependencies // [])[]?' "$resolved/package.json" 2>/dev/null)
    while IFS= read -r dep; do
      [ -n "$dep" ] || continue
      printf '%s\n' "$map" | map_has "$dep" \
        || fail "I4: $id depends on $dep, which is not present in $EXT_DIR — the extension cannot activate (Source Control hangs on \"Scanning folder for Git repositories...\")"
      queue+=("$dep")
    done <<< "$deps"
  done
  return 0
}

check_i5_dir_count() {
  local n; n=$(builtin_map | wc -l)
  [ "$n" -ge "$MIN_BUILTIN_DIRS" ] \
    || fail "I5: only $n built-in extension dirs are present (expected >= $MIN_BUILTIN_DIRS) — a prune went wrong"
  [ "$n" -le "$MAX_BUILTIN_DIRS" ] \
    || fail "I5: $n built-in extension dirs are present (expected <= $MAX_BUILTIN_DIRS) — the keep-list prune did not run"
  return 0
}

cmd_verify() {
  tree_present || { log "extensions tree absent ($EXT_DIR) — nothing to verify (tree-absent contract)"; return 0; }
  local roots; roots=$(copilot_roots)
  check_i1_copilot_absent
  check_i2_copilot_payload_absent "$roots"
  check_i3_js_stubs "$roots"
  check_i4_dependencies_resolve
  check_i5_dir_count
  log "verify OK — built-in dirs: $(builtin_map | wc -l), Copilot roots: $(printf '%s\n' "$roots" | grep -c .), closure: $(saved_ids | tr '\n' ' ')"
}

case "$MODE" in
  capture) cmd_capture ;;
  apply) cmd_apply ;;
  verify) cmd_verify ;;
  *) fail "usage: ide-hardening.sh [capture|apply|verify] (got '${MODE}')" ;;
esac
