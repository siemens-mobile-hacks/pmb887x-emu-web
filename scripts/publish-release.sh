#!/bin/bash
# Publishes VERSION's release on GitHub: pushes the branch and the tag
# vX.Y.Z to origin, then creates the release with the desktop packages, the
# signed APKs and their SHA256SUMS (or, when it exists, replaces its files
# and notes).  Run it after README's "Releasing" steps 1-3, wherever gh is
# logged in (gh auth login) with push access.
#
#   scripts/publish-release.sh [--draft] [--dry-run] [--yes] [--notes FILE] [--repo OWNER/NAME]
#
# --draft    a draft release, to publish from GitHub's page after a look
# --dry-run  the checks below and the plan, without pushing or uploading
#            (the checks that ask GitHub are skipped too)
# --yes      no question before pushing
# --notes    the release notes (default build/release-X.Y.Z/RELEASE-NOTES.md)
# --repo     the repository to publish on (default: origin's)
#
# It refuses to publish unless:
#   - the tag exists here, and the branch being pushed contains it
#   - every package is built for this version: two files for each of the six
#     desktop targets in build/desktop-dist, and both ABIs' release APKs in
#     build/android-apk, signed (with apksigner at hand: with the key whose
#     fingerprint doc/native/android.md gives)
#   - the pages the apps were packed with were staged at the tag, so Help >
#     About names the commit the tag does
#   - GitHub has each submodule commit the packages carry code of (qemu,
#     the bsp, pmb887x-emu's key library): the GPL sources must be findable
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

die() { echo "publish-release: $*" >&2; exit 1; }
note() { echo "publish-release: $*"; }

DRAFT=0 DRY=0 YES=0 NOTES="" REPO=""
while [ $# -gt 0 ]; do
  case "$1" in
    --draft) DRAFT=1; shift ;;
    --dry-run) DRY=1; shift ;;
    --yes) YES=1; shift ;;
    --notes) NOTES="${2:?--notes takes a file}"; shift 2 ;;
    --repo) REPO="${2:?--repo takes OWNER/NAME}"; shift 2 ;;
    *) die "unknown argument $1 (see the header of $0)" ;;
  esac
done

VERSION="$(tr -d '[:space:]' < VERSION)"
TAG="v$VERSION"
NOTES="${NOTES:-build/release-$VERSION/RELEASE-NOTES.md}"
[ -f "$NOTES" ] || die "no release notes at $NOTES (--notes FILE)"
! grep -qx 'TESTING' "$NOTES" || die "$NOTES still has its TESTING placeholder"

# owner/name from an https or ssh GitHub URL; nothing for another host
github_slug() {
  local s="$1"
  case "$s" in
    https://github.com/*) s="${s#https://github.com/}" ;;
    git@github.com:*) s="${s#git@github.com:}" ;;
    ssh://git@github.com/*) s="${s#ssh://git@github.com/}" ;;
    *) return 0 ;;
  esac
  s="${s%/}"
  echo "${s%.git}"
}
[ -n "$REPO" ] || REPO="$(github_slug "$(git remote get-url origin)")"
[ -n "$REPO" ] || die "origin is not a GitHub repository: --repo OWNER/NAME"

# ---- the tag and the branch ----------------------------------------------
TAG_COMMIT="$(git rev-parse -q --verify "refs/tags/$TAG^{commit}")" || die "no tag $TAG here (README, Releasing step 2)"
BRANCH="$(git symbolic-ref --short HEAD)" || die "HEAD is detached: check out the branch to push"
git merge-base --is-ancestor "$TAG_COMMIT" HEAD || die "$BRANCH does not contain $TAG"
note "$TAG is ${TAG_COMMIT:0:10}; $BRANCH is $(git rev-parse --short HEAD)"

# ---- the packages ----------------------------------------------------------
D=build/desktop-dist A=build/android-apk
FILES=(
  "$D/pmb887x-desktop-$VERSION-amd64.deb" "$D/pmb887x-desktop-$VERSION-x86_64.AppImage"
  "$D/pmb887x-desktop-$VERSION-arm64.deb" "$D/pmb887x-desktop-$VERSION-arm64.AppImage"
  "$D/pmb887x-desktop-$VERSION-win-x64.exe" "$D/pmb887x-desktop-$VERSION-win-x64.zip"
  "$D/pmb887x-desktop-$VERSION-win-arm64.exe" "$D/pmb887x-desktop-$VERSION-win-arm64.zip"
  "$D/pmb887x-desktop-$VERSION-mac-arm64.dmg" "$D/pmb887x-desktop-$VERSION-mac-arm64.zip"
  "$D/pmb887x-desktop-$VERSION-mac-x64.dmg" "$D/pmb887x-desktop-$VERSION-mac-x64.zip"
  "$A/pmb887x-$VERSION-arm64-v8a-release.apk" "$A/pmb887x-$VERSION-x86_64-release.apk"
)
missing=()
for f in "${FILES[@]}"; do [ -s "$f" ] || missing+=("$f"); done
[ ${#missing[@]} = 0 ] || die "missing (an unsigned APK is named -release-unsigned.apk):$(printf '\n  %s' "${missing[@]}")"

# Both staged pages carry the commit they were staged at; the packages hold
# those pages, so a page staged at another commit means the packages were too
for v in build/desktop-site/version.json build/android-site/site/version.json; do
  [ -f "$v" ] || die "no $v: the apps were not built here"
  c="$(sed -nE 's/.*"commit": *"([0-9a-f]+)".*/\1/p' "$v")"
  grep -q "\"version\": *\"$VERSION\"" "$v" || die "$v is not version $VERSION"
  [ -n "$c" ] && [ "$(git rev-parse -q --verify "$c^{commit}" || true)" = "$TAG_COMMIT" ] ||
    die "$v was staged at ${c:-an unknown commit}, not at $TAG: rebuild the apps at the tag"
done
note "the apps' pages were staged at $TAG"

APKSIGNER="$(ls build/android-sdk/build-tools/*/apksigner 2>/dev/null | tail -1 || true)"
[ -n "$APKSIGNER" ] || APKSIGNER="$(command -v apksigner || true)"
if [ -n "$APKSIGNER" ] && command -v java >/dev/null; then
  want="$(grep -m1 '^| Signing |' doc/native/android.md | grep -oE '([0-9A-F]{2}:){31}[0-9A-F]{2}' | tr -d : | tr 'A-F' 'a-f' || true)"
  [ -n "$want" ] || die "no release key fingerprint in doc/native/android.md's Signing row"
  for apk in "$A"/pmb887x-"$VERSION"-*-release.apk; do
    got="$("$APKSIGNER" verify --print-certs "$apk" | sed -n 's/.*certificate SHA-256 digest: //p' | head -1)"
    [ "$got" = "$want" ] || die "$apk is signed by ${got:-nothing}, not the release key $want"
  done
  note "both APKs are signed with the release key"
else
  note "no apksigner and java here: the APKs' signer is not checked"
fi

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
(cd "$STAGE" && for f in "${FILES[@]}"; do ln -s "$ROOT/$f" .; done && sha256sum -- * > SHA256SUMS)
UPLOAD=("${FILES[@]}" "$STAGE/SHA256SUMS")
note "${#UPLOAD[@]} files, $(du -chL "${FILES[@]}" | tail -1 | cut -f1)"

# ---- the plan ---------------------------------------------------------------
TITLE="pmb887x emulator $VERSION"
echo
echo "  push:     $BRANCH and $TAG to origin ($(git remote get-url origin))"
echo "  release:  $TITLE ($TAG) on $REPO$([ "$DRAFT" = 1 ] && echo ', as a draft')"
echo "  notes:    $NOTES"
printf '  file:     %s\n' "${FILES[@]##*/}" SHA256SUMS
echo
if [ "$DRY" = 1 ]; then
  note "dry run: nothing pushed or uploaded, GitHub not asked"
  exit 0
fi

# ---- GitHub -----------------------------------------------------------------
command -v gh >/dev/null || die "needs the GitHub CLI, gh"
gh auth status >/dev/null 2>&1 || die "gh is not logged in: gh auth login"
gh repo view "$REPO" >/dev/null || die "gh cannot see $REPO"

# the submodules whose code is in the packages, at their pinned commits
for path in qemu-native bsp pmb887x-emu; do
  name="$(git config -f .gitmodules --get-regexp '^submodule\..*\.path$' | awk -v p="$path" '$2 == p { sub(/^submodule\./, "", $1); sub(/\.path$/, "", $1); print $1 }')"
  url="$(git config -f .gitmodules --get "submodule.$name.url")"
  slug="$(github_slug "$url")"
  sha="$(git ls-tree "$TAG_COMMIT" "$path" | awk '{ print $3 }')"
  [ -n "$slug" ] || die "$path's source, $url, is not on GitHub: check by hand that it has $sha, then drop it from this list"
  gh api "repos/$slug/commits/$sha" --silent 2>/dev/null ||
    die "$slug has no commit $sha ($path's pin at $TAG): push it there first"
  note "$path's ${sha:0:10} is on $slug"
done

if [ "$YES" != 1 ]; then
  read -r -p "Push and publish? [y/N] " answer
  [[ "$answer" == [yY]* ]] || die "nothing pushed"
fi

git push origin "$BRANCH" "refs/tags/$TAG"

if gh release view "$TAG" --repo "$REPO" >/dev/null 2>&1; then
  note "$TAG is already released on $REPO: replacing its files and notes"
  gh release upload "$TAG" --repo "$REPO" --clobber "${UPLOAD[@]}"
  gh release edit "$TAG" --repo "$REPO" --title "$TITLE" --notes-file "$NOTES"
else
  args=(--repo "$REPO" --verify-tag --title "$TITLE" --notes-file "$NOTES")
  [ "$DRAFT" = 0 ] || args+=(--draft)
  gh release create "$TAG" "${args[@]}" "${UPLOAD[@]}"
fi
note "done: $(gh release view "$TAG" --repo "$REPO" --json url --jq .url)"
