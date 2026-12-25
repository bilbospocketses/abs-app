#!/usr/bin/env bash
# Turns the release tag into a version, and refuses a tag that does not match the repo.
#   resolve-version.sh --tag android-tv-vX.Y.Z --repo DIR --branch REF
#   resolve-version.sh --dry-run X.Y.Z --repo DIR
# Prints version=, version_code= and tag= lines for $GITHUB_OUTPUT.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

tag='' version='' dry_run='' repo='' branch=''
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die "missing value for $1"
  case "$1" in
    --tag) tag="$2" ;;
    --dry-run) dry_run=1 version="$2" ;;
    --repo) repo="$2" ;;
    --branch) branch="$2" ;;
    *) die "unknown option $1" ;;
  esac
  shift 2
done
[ -n "$repo" ] || die '--repo is required'

if [ -z "$dry_run" ]; then
  [[ "$tag" == android-tv-v* ]] || die "tag '$tag' is not android-tv-vX.Y.Z"
  version="${tag#android-tv-v}"
fi
version_code="$(version_code_for "$version")" || exit 1

if [ -z "$dry_run" ]; then
  [ -n "$branch" ] || die '--branch is required'
  git -C "$repo" merge-base --is-ancestor HEAD "$branch" || die "the tagged commit is not on $branch"
  # The newest version heading in the changelog is the version this commit says it is.
  latest="$(sed -nE 's/^## \[([0-9]+\.[0-9]+\.[0-9]+)\].*/\1/p' "$repo/CHANGELOG.md" | sed -n 1p)"
  [ "$latest" = "$version" ] ||
    die "tag $tag does not match CHANGELOG.md, whose newest version is '${latest:-none}'"
fi

echo "version=$version"
echo "version_code=$version_code"
echo "tag=android-tv-v$version"
