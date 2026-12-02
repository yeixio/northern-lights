#!/usr/bin/env bash
# Picks the next phone app release tag (app-vX.Y.Z) for the checked-out
# commit, checks the commit is ready to ship, and pushes the tag. The App
# release workflow runs it when someone presses Run workflow; it works the
# same from a terminal. Modeled on yeixio/matinee scripts/cut-release.sh.
#
#   BUMP=patch|minor|major   which part of the last stable app version goes up
#   VERSION=1.2.3[-beta.1]   an exact version instead (pre-releases need it)
#   NOTES_DIR=mobile/release-notes
#                            a stable release needs <NOTES_DIR>/<X.Y.Z>.txt,
#                            the stores' "What's New" (500 characters at most,
#                            Google Play's limit)
#   CI_WORKFLOWS="ci.yml mobile.yml"
#                            the commit must have passed these workflows...
#   FORCE=1                  ...unless FORCE is set
#   DRY_RUN=1                check and print the tag, but push nothing
#
# The first app release, with no app-v tag yet, is the version in
# packaging/appstore/metadata-ios.json.
#
# Prints tag=<tag>, version=<X.Y.Z[-suffix]> and prerelease=true|false, to
# $GITHUB_OUTPUT when set.
set -euo pipefail

BUMP="${BUMP:-patch}"
CI_WORKFLOWS="${CI_WORKFLOWS:-ci.yml mobile.yml}"
NOTES_DIR="${NOTES_DIR-mobile/release-notes}"
sha="$(git rev-parse HEAD)"

fail() {
  echo "::error title=Not released::$*" >&2
  exit 1
}

# App tags are app-vX.Y.Z; the server's are vX.Y.Z.
last="$(git tag -l 'app-v[0-9]*' --sort=-v:refname | grep -E '^app-v[0-9]+\.[0-9]+\.[0-9]+$' | head -n1 || true)"

# Spaces and a v, as phones type it, are fine: " V1.2.3" and "app-v1.2.3" are 1.2.3.
VERSION="$(printf '%s' "${VERSION:-}" | tr -d '[:space:]')"
VERSION="${VERSION#app-}"
VERSION="${VERSION#[vV]}"
if [ -n "$VERSION" ]; then
  version="$VERSION"
elif [ -z "$last" ]; then
  version="$(python3 -c 'import json; print(json.load(open("packaging/appstore/metadata-ios.json"))["version"])')"
  echo "No app release yet; the first is $version, from packaging/appstore/metadata-ios.json."
else
  IFS=. read -r major minor patch <<<"${last#app-v}"
  case "$BUMP" in
    major) version="$((major + 1)).0.0" ;;
    minor) version="${major}.$((minor + 1)).0" ;;
    patch) version="${major}.${minor}.$((patch + 1))" ;;
    *) fail "BUMP must be patch, minor or major, not '$BUMP'." ;;
  esac
fi
tag="app-v${version}"

[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] ||
  fail "$version isn't a version like 1.2.3 or 1.2.3-beta.1."
prerelease=false
[[ "$version" == *-* ]] && prerelease=true

if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
  fail "$tag already exists."
fi

# A new version must come after the last stable one: 1.2.3-beta.1 is
# older than 1.2.3, so only its 1.2.3 part counts.
if [ -n "$last" ]; then
  core="${version%%-*}"
  newest="$(printf '%s\n%s\n' "${last#app-v}" "$core" | sort -V | tail -n1)"
  if [ "$core" = "${last#app-v}" ] || [ "$newest" != "$core" ]; then
    fail "$tag doesn't come after the last app release, $last."
  fi
fi

# Two stable versions on one commit ship the same thing twice. A pre-release
# followed by the stable version on the same commit is fine.
for released in $(git tag --points-at "$sha" -l 'app-v[0-9]*'); do
  if [[ "$released" != *-* ]]; then
    fail "This commit is already released as $released. Merge something new first."
  fi
done

if [ -n "$NOTES_DIR" ] && [ "$prerelease" = false ]; then
  notes="$NOTES_DIR/$version.txt"
  [ -s "$notes" ] || fail "Add the What's New text as $notes on main first, then release again."
  length="$(python3 -c 'import sys; print(len(open(sys.argv[1], encoding="utf-8").read().strip()))' "$notes")"
  [ "$length" -le 500 ] || fail "$notes is $length characters; Google Play allows 500."
fi

if [ -z "${FORCE:-}" ]; then
  for workflow in $CI_WORKFLOWS; do
    run="$(gh run list --workflow "$workflow" --commit "$sha" --limit 1 --json databaseId,status,conclusion \
      --jq '.[0] | "\(.databaseId) \(.status) \(.conclusion)"')"
    read -r run_id status conclusion <<<"${run:-none none none}"
    if [ "$run_id" = none ]; then
      fail "$workflow hasn't run on ${sha:0:7}. Release from a commit on main, or set FORCE."
    fi
    if [ "$status" != completed ]; then
      echo "Waiting for $workflow on ${sha:0:7} to finish..."
      # Polled rather than gh run watch, which needs checks: read.
      while [ "$status" != completed ]; do
        sleep 30
        read -r status conclusion <<<"$(gh run view "$run_id" --json status,conclusion --jq '"\(.status) \(.conclusion)"')"
      done
    fi
    if [ "$conclusion" != success ]; then
      fail "$workflow didn't pass on ${sha:0:7} ($conclusion). Fix it first, or set FORCE."
    fi
  done
fi

echo "Releasing ${sha:0:7} as $tag (last app release ${last:-none})."
if [ -z "${DRY_RUN:-}" ]; then
  git tag -a "$tag" -m "Northern Lights Social $version" "$sha"
  git push origin "refs/tags/$tag"
fi

{
  echo "tag=$tag"
  echo "version=$version"
  echo "prerelease=$prerelease"
} | tee -a "${GITHUB_OUTPUT:-/dev/null}"
